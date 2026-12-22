const bareWord = /^[\w@%+=:,.\/\-]+$/v;

export function shellQuoted(value: string) {
  return bareWord.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}
