// Public settings for your Nutcracker site.
// Nothing secret belongs here — this file is served to anyone who visits the site.

export default {
  google: {
    // Optional "Continue with Google". Paste a free OAuth client ID here (see docs/SETUP.md → Google sign-in).
    clientId: '819790838683-2q94cf1phnkl006litlbqpflnrmr9otl.apps.googleusercontent.com',
    // Only this Google account may unlock the vault. It's stored as a SHA-256 hash,
    // so the address itself never appears on the public site.
    allowedEmailSha256: '24e3e7152dfcb6eff3c37128cb82cc793d634c0541cd01fe046fcd68d2ff999f',
  },

  // Your profile picture (also used for the site icon).
  avatar: 'assets/img/avatar.webp',

  // Front-door artwork. Add more paths and they crossfade every `interval` milliseconds.
  landing: {
    images: ['assets/img/landing.webp'],
    interval: 9000,
    credit: '', // e.g. 'Artwork by @artist'
  },

  // Telegram doesn't let web pages download files, so downloads go through a small relay
  // (relay/worker.js, a free Cloudflare Worker that only sees encrypted pieces). The relay address is
  // kept privately inside the vault; set it here only if you don't mind it being public.
  telegramRelay: '',

  // Optional: publish your encrypted vault file at this path so any browser can open the vault
  // with just your password (see docs/SETUP.md → Publishing vault.json).
  vaultFile: 'vault.json',
};
