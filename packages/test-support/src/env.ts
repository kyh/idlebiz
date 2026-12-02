const original = new Map<string, string | undefined>();

const put = (name: string, value: string | undefined) => {
  if (value === undefined) {
    Reflect.deleteProperty(process.env, name);
  } else {
    process.env[name] = value;
  }
};

/** Sets `name` (unsets it for `undefined`) until `restoreEnv` puts back what it was before the first stub. */
export const stubEnv = (name: string, value: string | undefined) => {
  if (!original.has(name)) {
    original.set(name, process.env[name]);
  }

  put(name, value);
};

/** Puts back every var `stubEnv` changed. A suite that stubs runs it in `afterEach`. */
export const restoreEnv = () => {
  for (const [name, value] of original) {
    put(name, value);
  }

  original.clear();
};
