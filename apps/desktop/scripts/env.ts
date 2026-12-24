const text = (value: string | undefined) => {
  const trimmed = value?.trim();

  return trimmed === "" ? undefined : trimmed;
};

/** This script's whole environment, live, for the builds and smokes it starts. */
export const inheritedEnv = () => process.env;

/** Unsets each of `names`, so nothing this script starts signs or publishes with one it was handed. */
export const dropVariables = (names: readonly string[]) => {
  for (const name of names) {
    Reflect.deleteProperty(process.env, name);
  }
};

/** The identity a pack signs as in place of the keychain's Developer ID, or undefined when blank. */
export const signingIdentity = () => text(process.env.APPLE_SIGNING_IDENTITY);

/** Whether this pack is a release, which only an exact `1` makes it. */
export const isRelease = () => process.env.IDLEBIZ_RELEASE === "1";

/** The spec that makes a pack a test pack, untrimmed: a blank one fails, never packs the real app. */
export const updateTestSpec = () => process.env.IDLEBIZ_PACK_UPDATE_TEST;

/** The save a test pack bakes in, untrimmed: a blank one is refused, never read as no test pack. */
export const testPackRoot = () => process.env.IDLEBIZ_TEST_PACK_ROOT;

/** The stand-in switch, untrimmed: any value but `1` is refused, since main would bill real logins. */
export const standInSwitch = () => process.env.IDLEBIZ_STAND_IN ?? "";

/** The save a development launch names, untrimmed: main resolves the same variable for itself. */
export const launchedRoot = () => process.env.IDLEBIZ_ROOT_DIR ?? "";

/** Names the notary key where electron-builder reads it. */
export const nameNotaryKey = (notary: {
  readonly issuer: string;
  readonly keyId: string;
  readonly keyPath: string;
}) => {
  process.env.APPLE_API_KEY = notary.keyPath;
  process.env.APPLE_API_KEY_ID = notary.keyId;
  process.env.APPLE_API_ISSUER = notary.issuer;
};

/** Keeps electron-builder from picking a signing identity of its own. */
export const refuseFoundIdentities = () => {
  process.env.CSC_IDENTITY_AUTO_DISCOVERY = "false";
};
