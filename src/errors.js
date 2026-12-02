// An error that knows which HTTP status it should become.
export class AppError extends Error {
  constructor(status, message, hint = null) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.hint = hint; // optional extra line for the error page
  }
}
