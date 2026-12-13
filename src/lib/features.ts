export function features() {
  return {
    compare: process.env.ATOMS_DISABLE_COMPARE !== "1",
    diagnostics: process.env.ATOMS_DISABLE_DIAGNOSTICS !== "1",
  };
}
