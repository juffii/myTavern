// SillyTavern's recover.js for myTavern's user accounts: sets a user's password (none when not given) and
// enables the user, in the data folder config.json names (or MYTAVERN_DATA_DIR). For an admin locked out, or
// one without a password on a server other devices reach, which refuses to start until it has one.
// Usage: npm run recover -- <handle> [password]
import { loadConfig } from '../src/server/config.ts';
import { UserStore, getPasswordHash, getPasswordSalt } from '../src/server/users.ts';

const [handle, password] = process.argv.slice(2);
if (!handle) {
  console.error('A tool for recovering lost myTavern accounts. Uses the "dataDir" setting from config.json.');
  console.error('Usage: npm run recover -- <handle> [password]');
  console.error('Example: npm run recover -- default-user my-new-password');
  process.exit(1);
}

const config = loadConfig();
const store = new UserStore(config.dataDir);
await store.init();
const user = await store.get(handle);
if (!user) {
  console.error(`User "${handle}" not found in ${config.dataDir}.`);
  process.exit(1);
}
if (!user.enabled) {
  console.log('User is disabled. Enabling...');
  user.enabled = true;
}
if (password) {
  console.log('Setting new password...');
  user.salt = getPasswordSalt();
  user.password = getPasswordHash(password, user.salt);
} else {
  console.log('Setting an empty password...');
  user.password = '';
  user.salt = '';
}
await store.set(user);
console.log('User recovered. A program will exit now.');
