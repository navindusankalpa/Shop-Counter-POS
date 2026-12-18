export function ErrorAlert({ message }: { readonly message: string }): React.JSX.Element {
  return (
    <div className="alert alert-error" role="alert">
      <span className="material-symbols-outlined" aria-hidden="true">
        error
      </span>
      <span>{message}</span>
    </div>
  );
}

export function SuccessAlert({ message }: { readonly message: string }): React.JSX.Element {
  return (
    <div className="alert alert-success" role="status">
      <span className="material-symbols-outlined" aria-hidden="true">
        check_circle
      </span>
      <span>{message}</span>
    </div>
  );
}
