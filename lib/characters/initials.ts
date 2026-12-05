// lib/characters/initials.ts
// A character's initials for an avatar circle with no portrait: the first
// letter of each word of the name, at most two.

export function initialsOf(name: string): string {
  return name
    .split(' ')
    .map((n) => n[0])
    .join('')
    .slice(0, 2);
}
