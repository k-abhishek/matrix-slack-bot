import { UnauthorizedError } from '../../shared/errors/app-error';
import type { PlatformActorContext } from './agent.types';

export interface PlatformAuthHeaders {
  Authorization: string;
  [key: string]: string;
}

export interface PlatformAuthProvider {
  getAuthHeaders(actor: PlatformActorContext): Promise<PlatformAuthHeaders>;
}

export interface ClerkTokenProviderOptions {
  staticBearerToken?: string;
  resolveUserToken?: (actor: PlatformActorContext) => Promise<string | null>;
}

/**
 * Provides Clerk Bearer JWT headers for AI-Matrix-backend `requireAuth`.
 * Supports a per-actor token resolver or a configured Clerk token.
 */
export class ClerkTokenAuthProvider implements PlatformAuthProvider {
  private readonly staticBearerToken?: string;
  private readonly resolveUserToken?: (actor: PlatformActorContext) => Promise<string | null>;

  constructor(options: ClerkTokenProviderOptions) {
    this.staticBearerToken = options.staticBearerToken?.trim() || undefined;
    this.resolveUserToken = options.resolveUserToken;
  }

  async getAuthHeaders(actor: PlatformActorContext): Promise<PlatformAuthHeaders> {
    let token: string | null | undefined = undefined;

    if (this.resolveUserToken) {
      token = await this.resolveUserToken(actor);
    }

    if (!token) {
      token = this.staticBearerToken;
    }

    if (!token) {
      throw new UnauthorizedError(
        'Missing Clerk authentication token for Agent Platform request'
      );
    }

    return {
      Authorization: token.startsWith('Bearer ') ? token : `Bearer ${token}`,
    };
  }
}
