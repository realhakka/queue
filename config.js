// Address of the queue server (Cloudflare). Guests never see this; the link they open is the GitHub one.
const API = 'https://queue.nrmfb.workers.dev/api/';
// The link guests open: this page's own folder.
const GUEST_LINK = new URL('.', location.href).href;
