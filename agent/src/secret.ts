// Reads the token from the terminal without echo (#7): it must not end up in the scrollback,
// screenshots or a chat with Claude.

const CTRL_C = "\x03";
const CTRL_D = "\x04";
const CTRL_U = "\x15";
const DELETE = "\x7f";
const ESCAPE_SEQUENCES = /\x1b(?:\[[0-9;?]*[~A-Za-z]|O[A-Za-z])?/g;

export type SecretInput = { value: string; done: boolean; aborted: boolean };

/** Applies typed or pasted terminal input to the secret read so far (pure, for tests). */
export function applySecretKeys(value: string, chunk: string): SecretInput {
  // drop escape sequences (arrow keys, bracketed paste markers) instead of adding their letters
  const text = chunk.replace(ESCAPE_SEQUENCES, "");
  for (const ch of text) {
    if (ch === "\r" || ch === "\n" || ch === CTRL_D) return { value, done: true, aborted: false };
    if (ch === CTRL_C) return { value, done: false, aborted: true }; // Ctrl+C
    if (ch === DELETE || ch === "\b") value = value.slice(0, -1);
    else if (ch === CTRL_U) value = ""; // Ctrl+U
    else if (ch >= " ") value += ch;
  }
  return { value, done: false, aborted: false };
}

export class SecretAborted extends Error {}

export function canReadHidden(): boolean {
  return process.stdin.isTTY === true && typeof process.stdin.setRawMode === "function";
}

export function readHidden(question: string): Promise<string> {
  const stdin = process.stdin;
  process.stdout.write(question);
  stdin.setRawMode(true);
  stdin.setEncoding("utf8");
  stdin.resume();
  return new Promise((resolve, reject) => {
    let value = "";
    const onData = (chunk: string | Buffer) => {
      const r = applySecretKeys(value, String(chunk));
      value = r.value;
      if (!r.done && !r.aborted) return;
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stdout.write("\n");
      if (r.aborted) reject(new SecretAborted("aborted"));
      else resolve(value);
    };
    stdin.on("data", onData);
  });
}
