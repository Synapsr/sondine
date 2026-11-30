// « Ouvrir Sondine à l'ouverture de session » (macOS login items). Only the
// published app writes the Mac's list: an unpackaged one (`pnpm dev`, the
// flow lab, a local build) is the bare Electron.app of node_modules, which
// would open alone at the next login. It keeps the switch's value in memory
// instead, so Settings and the first run behave the same.

export interface LoginItems {
  /** Whether Sondine opens at login, as macOS says (or as remembered, unpackaged). */
  get(): boolean;
  set(open: boolean): void;
}

export function loginItems(input: {
  readonly isPackaged: boolean;
  readonly read: () => boolean;
  readonly write: (open: boolean) => void;
}): LoginItems {
  if (input.isPackaged) return { get: input.read, set: input.write };
  let open = false;
  return {
    get: () => open,
    set: (value) => {
      open = value;
    },
  };
}
