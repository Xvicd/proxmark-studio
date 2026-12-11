// Client command paths are whitespace-separated. Tokenizing the command lets us
// catch embedded verbs (ndefwrite, csetblk, gdmwipe, ...) without treating
// option values like --pwd, --create or --write as dangerous commands.
const DANGEROUS_TOKENS: RegExp[] = [
  /^(?:c|gdm)?wipe$/i,
  /^(?:c|g|gdm)set/i,
  /^(?:c|g)load$/i,
  /write/i,
  /^delete/i,
  /format/i,
  /^passprotect/i,
  /^slixprotect/i,
  /^otptear$/i,
  /^dangerraw$/i,
  /^gen3freeze$/i,
  /^cfinalize$/i,
  /^(?:chkey|updkey|updakey|setkey|changekey)$/i,
  /^pin(?:change|reset|unblock)$/i,
  /pwd$/i,
  /^setpin$/i,
  /^configcard$/i,
  /^tidset/i,
  /^tiderase$/i,
  /^tidcreate/i,
  /^tidprovision$/i,
  /^block$/i,
  /^protect$/i,
  /^tamper$/i,
  /^setconfig$/i,
  /^clearrecfile$/i,
  /^changefs$/i,
  /^provision$/i,
  /^modify$/i,
  /^create/i,
  /^ch[a-z]*settings$/i,
  /^restore$/i,
  /^wrbl$/i,
  /^clone$/i,
  /^flash$/i,
  /^erase$/i,
  /^setuid$/i,
  /^unlock$/i,
  /^migrate$/i,
  /^upgrade$/i,
  /^setcap$/i,
  /^value$/i,
];

const DANGEROUS_FLAGS: RegExp[] = [/^--erase$/i, /^--wipe$/i];

function isArgumentToken(token: string): boolean {
  return /[\\/]/.test(token) || token.includes(".");
}

export function isDangerousCommand(command: string): boolean {
  const text = command.trim();
  // `--load` is only dangerous for factory data; other `load` commands are safe.
  if (/\bfactorydata\b.*--load/i.test(text)) return true;

  return text.split(/\s+/).some((raw) => {
    const token = raw
      .replace(/^["']|["']$/g, "")
      .replace(/[;,]+$/g, "");
    if (!token) return false;

    if (token.startsWith("-")) {
      return DANGEROUS_FLAGS.some((pattern) => pattern.test(token));
    }

    // Paths, URLs and file names are arguments, not command verbs.
    if (isArgumentToken(token)) return false;

    return DANGEROUS_TOKENS.some((pattern) => pattern.test(token));
  });
}
