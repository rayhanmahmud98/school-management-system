export interface ApiErrorDetail {
  field: string;
  message: string;
}

export interface ApiErrorResponse {
  error: {
    code: string;
    message: string;
    details?: ApiErrorDetail[];
    requestId?: string;
  };
}

export interface HealthLiveResponse {
  status: 'ok';
  timestamp: string;
}

export interface HealthReadyResponse {
  status: 'ready' | 'not_ready';
  database: {
    configured: boolean;
    connected: boolean;
    schemaReady: boolean;
    message?: string;
  };
  timestamp: string;
}
