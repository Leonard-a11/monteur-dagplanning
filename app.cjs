// Startbestand voor Plesk / Phusion Passenger (die laadt CommonJS).
// In Plesk: Node.js → "Application Startup File" = app.cjs
import('./src/server.js').catch((err) => {
  console.error(err);
  process.exit(1);
});
