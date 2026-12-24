export const STRIPE_SECRET_KEY = "STRIPE_SECRET_KEY";
export const PRINTFUL_TOKEN = "PRINTFUL_TOKEN";
export const RESEND_API_KEY = "RESEND_API_KEY";
export const WHOP_API_KEY = "WHOP_API_KEY";

/** Every key IdleBiz itself uses that the whole company shares, by name: a misspelt one would read as no key and quietly turn its feature off. */
export const SECRET_NAMES = [
  STRIPE_SECRET_KEY,
  PRINTFUL_TOKEN,
  RESEND_API_KEY,
  WHOP_API_KEY,
] as const;

type SecretName = (typeof SECRET_NAMES)[number];

/** Where main keeps the values set_env set, one key each. */
export const ENV_PREFIX = "ENV/";

export type EnvSecretName = `${typeof ENV_PREFIX}${string}`;

const VERCEL_PREFIX = "VERCEL/";

type VercelTokenName = `${typeof VERCEL_PREFIX}${string}`;

/** Where main keeps a product's Vercel token, one a product, since each reaches that product's project alone. */
export const vercelTokenName = (productId: string): VercelTokenName =>
  `${VERCEL_PREFIX}${productId}`;

export type SecretKey = SecretName | EnvSecretName | VercelTokenName;

/** Whether `name` is one the vault keeps: anything else beside its keys is no key of IdleBiz's. */
export const isSecretKey = (name: string): name is SecretKey =>
  name.startsWith(ENV_PREFIX) ||
  name.startsWith(VERCEL_PREFIX) ||
  SECRET_NAMES.some((known) => known === name);
