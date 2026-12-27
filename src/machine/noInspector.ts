import inspector from "node:inspector";

/** Node opens its inspector when a process gets SIGUSR1, and members'
 *  commands run as this program's user: through it one could use the browser
 *  whose pipe the program holds (services/machineBrowserScripts.ts). The first
 *  import of the program. */
process.on("SIGUSR1", () => undefined);
if (inspector.url() && !process.execArgv.some((arg) => arg.startsWith("--inspect"))) inspector.close();
