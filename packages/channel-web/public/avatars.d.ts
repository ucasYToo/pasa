type Label = { readonly zh: string; readonly en: string };
export const avatars: readonly ["orbit", "shade", "sprout", "fox", "pixel", "scout",
  "bunny", "bee", "panda", "shark", "crab", "mage", "jelly", "frog", "phoenix", "owl", "builder", "nova",
  "ninja_skippy", "ninja_rollie", "ninja_snoozy",
  "researcher_skippy", "researcher_rollie", "researcher_snoozy",
  "student_skippy", "student_rollie", "student_snoozy"];
type Avatar = typeof avatars[number];
type Role = "pa" | "shadow";
export function roleAvatar(settings: Partial<Record<Role, { avatar?: Avatar }>> | undefined, role: Role): Avatar;
export const cats: readonly Label[];
export const themes: readonly (Label & { readonly keys: readonly [Avatar, Avatar, Avatar] })[];
