import crypto from 'node:crypto';
import { AppError } from '../../shared/errors/app-error';

export interface EncryptedTokenPayload {
  encryptedData: string;
  iv: string;
  authTag: string;
  keyId: string;
}

export interface TokenVaultOptions {
  masterKey?: string;
  keyId?: string;
  previousKey?: string;
  nodeEnv?: string;
}

function parseKey(rawKey: string | undefined, nodeEnv: string): Buffer {
  if (!rawKey) {
    if (nodeEnv === 'production') {
      throw new AppError(
        'ENCRYPTION_MASTER_KEY must be configured in production',
        500,
        'VAULT_CONFIG_ERROR',
        false
      );
    }
    return crypto
      .createHash('sha256')
      .update('matrix-slack-dev-encryption-key-fallback-32b')
      .digest();
  }

  if (/^[0-9a-fA-F]{64}$/.test(rawKey)) {
    return Buffer.from(rawKey, 'hex');
  }

  try {
    const buf = Buffer.from(rawKey, 'base64');
    if (buf.length === 32) {
      return buf;
    }
  } catch {
    // Fall through
  }

  return crypto.createHash('sha256').update(rawKey).digest();
}

export class TokenVaultService {
  private readonly primaryKey: Buffer;
  private readonly previousKey?: Buffer;
  private readonly keyId: string;

  constructor(options: TokenVaultOptions = {}) {
    const nodeEnv = options.nodeEnv ?? process.env.NODE_ENV ?? 'development';
    this.primaryKey = parseKey(options.masterKey, nodeEnv);
    this.previousKey = options.previousKey ? parseKey(options.previousKey, nodeEnv) : undefined;
    this.keyId = options.keyId || 'v1';
  }

  encrypt(plaintext: string): EncryptedTokenPayload {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.primaryKey, iv);
    let encrypted = cipher.update(plaintext, 'utf8', 'base64');
    encrypted += cipher.final('base64');
    const authTag = cipher.getAuthTag().toString('base64');

    return {
      encryptedData: encrypted,
      iv: iv.toString('base64'),
      authTag,
      keyId: this.keyId,
    };
  }

  decrypt(payload: EncryptedTokenPayload): string {
    try {
      return this.decryptWithKey(payload, this.primaryKey);
    } catch (primaryErr) {
      if (this.previousKey) {
        return this.decryptWithKey(payload, this.previousKey);
      }
      throw primaryErr;
    }
  }

  private decryptWithKey(payload: EncryptedTokenPayload, key: Buffer): string {
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(payload.iv, 'base64')
    );
    decipher.setAuthTag(Buffer.from(payload.authTag, 'base64'));
    let decrypted = decipher.update(payload.encryptedData, 'base64', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
  }
}
