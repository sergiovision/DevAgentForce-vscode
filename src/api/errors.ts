export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly hint?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  get isUnauthorized(): boolean {
    return this.status === 401 || this.code === 'unauthorized';
  }
}

/** The server answered, but without the editor routes: DevAgentForce is too old. */
export class RoutesMissingError extends ApiError {
  constructor() {
    super(404, 'routes_missing', 'This DevAgentForce does not have the editor routes yet. Update DevAgentForce.');
    this.name = 'RoutesMissingError';
  }
}

/** Could not reach the server at all. */
export class OfflineError extends Error {
  constructor(message = 'DevAgentForce is not reachable.') {
    super(message);
    this.name = 'OfflineError';
  }
}

export function isApiError(err: unknown, code?: string): err is ApiError {
  return err instanceof ApiError && (code === undefined || err.code === code);
}
