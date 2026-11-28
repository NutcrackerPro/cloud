import { TelegramStore } from './telegram.js';
import { DriveStore } from './gdrive.js';
import { S3Store } from './s3.js';
import { LocalStore } from './local.js';

export const KINDS = {
  telegram: {
    name: 'Telegram',
    capacity: 'Unlimited',
    blurb: 'No storage cap. Your own bot posts encrypted pieces into a private channel only you can see.',
    speed: 'Upload speed grows with each extra bot you add (up to 20).',
  },
  gdrive: {
    name: 'Google Drive',
    capacity: '15 GB',
    blurb: 'Your own Google account, in a hidden app folder. Fast and very reliable — good as a backup copy.',
    speed: 'Fast both ways.',
  },
  s3: {
    name: 'Cloudflare R2 / Backblaze B2',
    capacity: '10 GB each',
    blurb: 'An S3 bucket. R2 is the fastest option here and downloads are free; B2 needs no card.',
    speed: 'Fastest — 50 MB/s+ on a fast line.',
  },
  local: {
    name: 'This device',
    capacity: 'Testing only',
    blurb: 'Keeps encrypted pieces in this browser. Uses this device’s disk, so only for trying things out.',
    speed: 'Instant.',
  },
};

export function createStore(cfg, ctx) {
  switch (cfg.kind) {
    case 'telegram': return new TelegramStore(cfg, ctx);
    case 'gdrive': return new DriveStore(cfg, ctx);
    case 's3': return new S3Store(cfg, ctx);
    case 'local': return new LocalStore(cfg, ctx);
    default: throw new Error(`Unknown storage type: ${cfg.kind}`);
  }
}
