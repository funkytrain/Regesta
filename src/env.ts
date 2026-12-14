/**
 * Reads the .env file of the folder it is started from, if there is one.
 *
 * To be imported before anything else: many modules look at the environment
 * as soon as they load. What is already set, on the command line or in
 * docker-compose.yml, wins over the file.
 */

try {
  process.loadEnvFile();
} catch (e) {
  if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
}
