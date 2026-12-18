/** Pre-rename aircraft keys -> current key (2026-12-18 rename; saved selections keep working). */
export const AIRCRAFT_KEY_ALIASES: Readonly<Record<string, string>> = {
  'viper-t21': 'crotalus-21', 'atlantic-9': 'pelagia-9', 'strike-15': 'acantha-15',
  'shadow-35': 'umbra-35', 'aurora-07': 'borealis-7', 'titan-99': 'bastion-99',
  'falcon-16': 'accipiter-16', 'spectre-03': 'revenant-3', 'thunder-97': 'brontide-97',
  'raptor-22': 'aquila-22', 'tornado-04': 'foehn-4', 'typhoon-08': 'sirocco-8',
  'athena-s': 'pallas-s', 'hornet-18': 'vespa-18', 'black-eagle-12': 'noctua-12',
  'apollo-castle-37': 'helios-keep-37',
};

export function resolveAircraftKey(key: string): string {
  return AIRCRAFT_KEY_ALIASES[key] ?? key;
}
