// Minimal Deno global declaration so tests can import Edge Function shared
// modules (which read Deno.env) under Node's type stripping. The Deno
// references are only evaluated inside functions the tests never call; this
// file only satisfies the typechecker and is never loaded at runtime.
declare const Deno: {
  env: {
    get(key: string): string | undefined;
  };
};
