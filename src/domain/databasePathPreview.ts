const DATABASE_FILE = 'orbitographer.sqlite3';

function isWindowsStylePath(value: string): boolean {
  return /^[A-Za-z]:/.test(value) || value.startsWith('\\\\');
}

/**
 * Preview the catalog file path while the user edits the database folder field.
 * Preserves the native saved path when unchanged, treats leading `/` as a POSIX
 * absolute path (where `\` is a valid filename character rather than a separator),
 * and handles Windows drive/UNC paths and relative paths cleanly.
 */
export function formatDatabasePathPreview(
  databaseDirectory: string,
  savedDirectory: string,
  savedPath: string
): string {
  if (databaseDirectory === savedDirectory) return savedPath;
  if (!databaseDirectory) return DATABASE_FILE;

  // POSIX absolute path: `/` is the only separator; literal `\` characters stay intact.
  if (databaseDirectory.startsWith('/')) {
    const trimmed = databaseDirectory.replace(/\/+$/, '');
    return trimmed + '/' + DATABASE_FILE;
  }

  // Windows drive or UNC path: `\` and `/` are separators; join with `\`.
  if (isWindowsStylePath(databaseDirectory)) {
    if (/^[A-Za-z]:[\\/]*$/.test(databaseDirectory)) {
      return databaseDirectory.slice(0, 2) + '\\' + DATABASE_FILE;
    }
    const trimmed = databaseDirectory.replace(/[\\/]+$/, '');
    return trimmed + '\\' + DATABASE_FILE;
  }

  // Relative path: prefer the saved connection's path convention when known.
  const windowsStyle = isWindowsStylePath(savedDirectory)
    || (!savedDirectory.startsWith('/') && databaseDirectory.includes('\\') && !databaseDirectory.includes('/'));
  if (windowsStyle) {
    return databaseDirectory.replace(/[\\/]+$/, '') + '\\' + DATABASE_FILE;
  }
  return databaseDirectory.replace(/\/+$/, '') + '/' + DATABASE_FILE;
}
