import * as lamp from '../ewelink.mjs';
import * as tv from '../tv.mjs';
import { createApp } from './app.mjs';

const port = Number(process.env.PORT || 8080);
const server = createApp({
  apiKey: process.env.API_KEY,
  publicUrl: (process.env.PUBLIC_URL || `http://localhost:${port}`).replace(/\/$/, ''),
  lamp,
  tv,
});
server.listen(port, () => console.log(`listening on ${port}`));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => server.close(() => process.exit(0)));
