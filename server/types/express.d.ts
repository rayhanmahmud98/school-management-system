import type { AuthenticatedUser, UserRole } from '../../shared/schemas/auth.ts';

declare global {
  namespace Express {
    interface Request {
      requestId: string;
      auth?: {
        user: AuthenticatedUser;
        sessionId: string;
        tokenHash: string;
        role: UserRole;
      };
    }
  }
}

export {};
