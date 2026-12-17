import pino from 'pino';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { Stream } from 'node:stream';
import { env } from '../config/env.js';
import { redactSecrets } from '../utils/crypto.js';

export const knownEnvSecrets = [...new Set([
  ...String(env.GEMINI_API_KEYS || '').replaceAll(String.fromCharCode(10), ',').split(','),
  env.GEMINI_API_KEY || '',
  ...Array.from({ length: 10 }, (_, index) => env[`GEMINI_API_KEY_${index + 1}`] || '')
].map(value => value.trim()).filter(value => value.length >= 8))];
const secretPaths = [
  'req.headers.authorization','req.headers.cookie','password','token','apiKey',
  'api_key','key','encrypted_key','secret','botToken','GEMINI_API_KEY','GEMINI_API_KEYS',
  ...Array.from({ length: 10 }, (_, index) => `GEMINI_API_KEY_${index + 1}`)
];

function isTransportObject(value) {
  return Buffer.isBuffer(value)
    || value instanceof IncomingMessage
    || value instanceof ServerResponse
    || value instanceof Socket
    || value instanceof Stream;
}

export const logger = pino({
  level: env.LOG_LEVEL,
  redact: { paths: secretPaths, censor: '[REDACTED]' },
  serializers: {
    err(error) {
      if (!error) return error;
      return { type: error.name, message: redactSecrets(error.message), stack: redactSecrets(error.stack) };
    },
    req(req) {
      return { id: req.id, method: req.method, url: redactSecrets(req.url), remoteAddress: req.remoteAddress };
    },
    res(res) {
      return { statusCode: res?.statusCode };
    }
  },
  base: undefined,
  timestamp: pino.stdTimeFunctions.isoTime,
  hooks: {
    logMethod(args, method) {
      const seen = new WeakSet();
      const sanitize = value => {
        if (typeof value === 'string') return redactSecrets(value, knownEnvSecrets);
        if (!value || typeof value !== 'object') return value;
        // Leave Node transport objects intact for Pino's serializers; never walk their
        // cyclic request/socket internals or copy large Buffer payloads.
        if (isTransportObject(value)) return value;
        if (seen.has(value)) return '[Circular]';
        seen.add(value);
        if (value instanceof Error) {
          return {
            name: value.name,
            message: redactSecrets(value.message, knownEnvSecrets),
            stack: redactSecrets(value.stack, knownEnvSecrets)
          };
        }
        if (Array.isArray(value)) return value.map(sanitize);
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [
          key,
          key === 'req' || key === 'res' ? item : sanitize(item)
        ]));
      };
      return method.apply(this, args.map(sanitize));
    }
  }
});
