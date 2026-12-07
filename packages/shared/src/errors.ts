export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, statusCode: number, code: string) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export const NotFoundError = (message: string) => new AppError(message, 404, 'not_found');
export const ValidationError = (message: string) => new AppError(message, 400, 'validation_error');
export const ConflictError = (message: string) => new AppError(message, 409, 'conflict');
export const UnauthorizedError = (message: string) => new AppError(message, 401, 'unauthorized');
export const ForbiddenError = (message: string) => new AppError(message, 403, 'forbidden');
