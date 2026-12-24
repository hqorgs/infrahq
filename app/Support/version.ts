import pkg from '../../package.json'

/** The version of this install, from package.json. `bun scripts/sync-version.ts` carries it into the files that cannot read it. */
export const APP_VERSION: string = pkg.version
