import type { Space } from '../data/types';

/** "Michael I. Jordan, Jane Doe" for a shared office; empty when nobody is listed. */
export const occupantNames = (space: Space): string => (space.occupants ?? []).join(', ');

/** The room name with its occupant(s) after it: "Faculty Office 4123 · Michael I. Jordan". */
export const spaceTitle = (space: Space): string => {
  const names = occupantNames(space);
  return names ? `${space.name} · ${names}` : space.name;
};

/** "Michael I. Jordan" → ["Michael I.", "Jordan"], so a name can wrap onto two short map lines. */
export function nameLines(name: string): string[] {
  const at = name.trim().lastIndexOf(' ');
  return at > 0 ? [name.slice(0, at).trim(), name.slice(at + 1).trim()] : [name.trim()];
}
