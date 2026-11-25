/**
 * A manual catalog choice suspends automatic scene switching, but never the
 * native journal importer. Choosing CURRENT SYSTEM clears that preference.
 * Keep journal SystemAddress values as exact decimal strings.
 */
export function shouldFollowJournalSystem(
  manualSelection: boolean, currentAddress: string | null, viewedAddress: string
): boolean {
  return !manualSelection && currentAddress !== null &&
    currentAddress.length > 0 && currentAddress !== viewedAddress;
}
