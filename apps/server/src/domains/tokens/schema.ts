export type Actor = {
  accountId: string;
  accountName: string;
  tokenHash: string;
  tokenName: string;
};

export type AuthEnv = { Variables: { actor: Actor } };
