import path from 'node:path';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  powerMonitor,
  safeStorage,
  session,
  type OpenDialogOptions,
  type SaveDialogOptions,
} from 'electron';
import { closeAppDatabase, openAppDatabase, type AppDatabase } from './db/appDatabase';
import { resolveBackupsDir, resolveDataDir } from './db/paths';
import { logError, logInfo } from './logger';
import { registerIpcHandlers } from './ipc/register';
import { configureSessionSecurity, hardenWebContents } from './security';
import { listAuditLog } from './services/audit';
import { AuthService } from './services/authService';
import { BillingService } from './services/billingService';
import { DayService } from './services/dayService';
import { PrintService } from './services/printService';
import { ReturnService } from './services/returnService';
import { TaxInvoiceService } from './services/taxInvoiceService';
import { printInvoiceHtml } from './printing/invoicePrint';
import { writeReportPdf } from './printing/reportPdf';
import { ExportService } from './services/exportService';
import { BackupService } from './services/backupService';
import {
  applyPendingRestore,
  latestSchemaVersion,
  RestoreService,
  type RestoreOutcome,
} from './services/restoreService';
import { argon2idHasher } from './services/hasher';
import { UpdateService } from './services/updateService';
import { createFileKeyStore } from './backup/keyStore';

const BACKUP_KEY_FILE = 'backup-key.json';
import { createElectronUpdaterPort, createHttpPolicySource } from './updates/electronUpdater';
import { POLICY_URL } from '../shared/update';
import { writeAudit } from './services/audit';
import { ReportService } from './services/reportService';
import { InventoryService } from './services/inventoryService';
import { ShopService } from './services/shopService';
import { UserService } from './services/userService';

let mainWindow: BrowserWindow | null = null;
let appDb: AppDatabase | null = null;
const backgroundTimers: NodeJS.Timeout[] = [];
/** Paths come only from the file and folder dialogs. The renderer names the action, never the path. */
let chosenRestoreFile: string | null = null;
let chosenBackupFolder: string | null = null;

function takeChosen(read: () => string | null, clear: () => void): string | null {
  const value = read();
  clear();
  return value;
}
const UPDATE_INSTALL_DELAY_MS = 10_000;
const STARTUP_UPDATE_WAIT_MS = 60_000;
const UPDATE_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
const UPDATE_RETRY_INTERVAL_MS = 5 * 60 * 1000;

function resolveMigrationsDir(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'migrations')
    : path.join(app.getAppPath(), 'migrations');
}

function createWindow(): void {
  const window = new BrowserWindow({
    width: 1366,
    height: 768,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    backgroundColor: '#F2F4F6',
    title: 'Shop Counter POS',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });

  mainWindow = window;
  window.once('ready-to-show', () => {
    window.show();
  });
  window.on('closed', () => {
    if (mainWindow === window) {
      mainWindow = null;
    }
  });

  hardenWebContents(window.webContents);
  void window.loadFile(path.join(__dirname, '../../renderer/index.html'));
}

function stopAutoLockTimer(): void {
  for (const timer of backgroundTimers.splice(0)) {
    clearInterval(timer);
  }
}

function start(): void {
  if (process.platform === 'win32') {
    app.setAppUserModelId('lk.shopcounter.pos');
  }

  app.on('second-instance', () => {
    if (!mainWindow) {
      return;
    }
    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    mainWindow.focus();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('before-quit', () => {
    stopAutoLockTimer();
    if (!appDb) {
      return;
    }
    try {
      closeAppDatabase(appDb.db);
      logInfo('Database closed cleanly.');
    } catch (error) {
      logError('shutdown', error);
    } finally {
      appDb = null;
    }
  });

  void app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    configureSessionSecurity(session.defaultSession);

    const dataDir = resolveDataDir(process.env);
    let restoreOutcome: RestoreOutcome;
    try {
      restoreOutcome = applyPendingRestore(dataDir, latestSchemaVersion(resolveMigrationsDir()));
      if (restoreOutcome.status === 'refused') {
        logError('restore', new Error(restoreOutcome.reason));
      }
      appDb = openAppDatabase({
        dataDir,
        migrationsDir: resolveMigrationsDir(),
      });
      logInfo(
        `Database opened: schema v${appDb.schemaVersion}, integrity check ${appDb.integrityCheck}, applied ${appDb.appliedMigrations.length} migration(s).`,
      );
    } catch (error) {
      logError('startup', error);
      dialog.showErrorBox(
        'Shop Counter POS could not start',
        'The local database could not be opened. Close any other copy of the app, check that there is free disk space, and try again. If the problem continues, restore your latest backup.',
      );
      app.quit();
      return;
    }

    const db = appDb.db;
    if (restoreOutcome.status === 'applied') {
      writeAudit(db, new Date().toISOString(), null, 'backup.restored', {
        backup: restoreOutcome.backupName,
        safetyBackup: restoreOutcome.safetyName,
      });
      logInfo(`Restored backup ${restoreOutcome.backupName}. Safety backup: ${restoreOutcome.safetyName}.`);
    }
    const auth = new AuthService(db);
    const shop = new ShopService(db);
    const users = new UserService(db);
    const inventory = new InventoryService(db);
    const billing = new BillingService(db);
    const backupKeys = createFileKeyStore(path.join(dataDir, BACKUP_KEY_FILE), {
      available: () => safeStorage.isAsyncEncryptionAvailable(),
      wrap: (plain) => safeStorage.encryptStringAsync(plain.toString('base64')),
      unwrap: async (wrapped) =>
        Buffer.from((await safeStorage.decryptStringAsync(wrapped)).result, 'base64'),
    });
    await backupKeys.prime();
    const backups = new BackupService(db, {
      primaryDir: resolveBackupsDir(dataDir),
      keys: backupKeys,
      verifyOwnerPassword: async (actorId, password) => {
        const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(actorId) as
          | { password_hash: string }
          | undefined;
        return row !== undefined && (await argon2idHasher.verify(row.password_hash, password));
      },
    });
    const day = new DayService(db, {
      backups,
      onBackupError: (error) => logError('day-close backup', error),
    });
    const restore = new RestoreService(db, backups, {
      dataDir,
      hasher: argon2idHasher,
      maxSchemaVersion: latestSchemaVersion(resolveMigrationsDir()),
      keys: backupKeys,
    });
    const returns = new ReturnService(db);
    const invoices = new TaxInvoiceService(db);
    const printing = new PrintService(db, { billing, day, returns });
    const updates = new UpdateService(db, {
      currentVersion: app.getVersion(),
      enabled: app.isPackaged,
      updater: createElectronUpdaterPort(() => {
        backups.createBackup('pre-update');
      }),
      policy: createHttpPolicySource(POLICY_URL),
      hasOpenBill: () => billing.getState().bill !== null,
    });
    const reports = new ReportService(db);
    const exports = new ExportService(db, reports);

    registerIpcHandlers(ipcMain, {
      auth,
      shop,
      users,
      inventory,
      billing,
      day,
      printing,
      returns,
      invoices,
      reports,
      exports,
      restore,
      backups,
      updates,
      onDayClosed: () => {
        setTimeout(() => {
          if (updates.onDayClosed()) {
            logInfo('Installing the update after day close.');
          }
        }, UPDATE_INSTALL_DELAY_MS);
      },
      chooseBackupFolder: async () => {
        const options: OpenDialogOptions = {
          title: 'Choose the second backup folder',
          properties: ['openDirectory'],
        };
        const result = mainWindow
          ? await dialog.showOpenDialog(mainWindow, options)
          : await dialog.showOpenDialog(options);
        chosenBackupFolder = result.canceled || result.filePaths.length === 0 ? null : (result.filePaths[0] ?? null);
        return chosenBackupFolder;
      },
      takeChosenBackupFolder: () => takeChosen(() => chosenBackupFolder, () => (chosenBackupFolder = null)),
      takeChosenRestoreFile: () => takeChosen(() => chosenRestoreFile, () => (chosenRestoreFile = null)),
      chooseRestoreFile: async () => {
        const options: OpenDialogOptions = {
          title: 'Choose a backup to restore',
          properties: ['openFile'],
          filters: [{ name: 'Shop Counter backup', extensions: ['scpbk'] }],
        };
        const result = mainWindow
          ? await dialog.showOpenDialog(mainWindow, options)
          : await dialog.showOpenDialog(options);
        chosenRestoreFile = result.canceled || result.filePaths.length === 0 ? null : (result.filePaths[0] ?? null);
        return chosenRestoreFile;
      },
      restartApp: () => {
        // Give the renderer a moment to receive the reply before the app closes.
        setTimeout(() => {
          app.relaunch();
          app.quit();
        }, 500);
      },
      chooseExportFolder: async (title) => {
        const options: OpenDialogOptions = {
          title,
          properties: ['openDirectory', 'createDirectory'],
        };
        const result = mainWindow
          ? await dialog.showOpenDialog(mainWindow, options)
          : await dialog.showOpenDialog(options);
        return result.canceled || result.filePaths.length === 0 ? null : (result.filePaths[0] ?? null);
      },
      saveReportPdf: async (html, defaultName) => {
        const options: SaveDialogOptions = {
          title: 'Save report as PDF',
          defaultPath: defaultName,
          filters: [{ name: 'PDF', extensions: ['pdf'] }],
        };
        const result = mainWindow
          ? await dialog.showSaveDialog(mainWindow, options)
          : await dialog.showSaveDialog(options);
        if (result.canceled || !result.filePath) {
          return null;
        }
        await writeReportPdf(html, result.filePath);
        return result.filePath;
      },
      printInvoiceDocument: printInvoiceHtml,
      listAudit: (limit) => listAuditLog(db, limit),
      appVersion: app.getVersion(),
      getSchemaVersion: () => appDb?.schemaVersion ?? 0,
      onError: (error) => logError('ipc', error),
    });

    const runDailyBackup = (): void => {
      try {
        if (backups.ensureDailyBackup() !== null) {
          logInfo('Daily backup saved.');
        }
      } catch (error) {
        logError('daily backup', error);
      }
    };
    runDailyBackup();
    backgroundTimers.push(setInterval(runDailyBackup, 60 * 60 * 1000));

    backgroundTimers.push(setInterval(() => {
      if (auth.lockIfIdle(powerMonitor.getSystemIdleTime())) {
        logInfo('Session locked after idle timeout.');
      }
    }, 5000));

    const runUpdateCheck = (): void => {
      const state = updates.status().state;
      if (state === 'checking' || state === 'downloading' || state === 'installing') {
        return;
      }
      updates.check().catch((error: unknown) => logError('update check', error));
    };

    if (updates.hasPendingSecurity()) {
      const startup = await Promise.race([
        updates.onStartup(),
        new Promise<'none'>((resolve) => setTimeout(() => resolve('none'), STARTUP_UPDATE_WAIT_MS)),
      ]);
      if (startup === 'installing') {
        logInfo('Installing a security update before sign-in.');
        return;
      }
    } else {
      runUpdateCheck();
    }
    backgroundTimers.push(setInterval(runUpdateCheck, UPDATE_CHECK_INTERVAL_MS));
    backgroundTimers.push(
      setInterval(() => {
        if (updates.needsRetry()) {
          runUpdateCheck();
        }
      }, UPDATE_RETRY_INTERVAL_MS),
    );
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  start();
}
