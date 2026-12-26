// Preserve the saved IDs and atlas order. Each wardrobe row lists one key per cat.
export const avatars = ["orbit", "shade", "sprout", "fox", "pixel", "scout",
  "bunny", "bee", "panda", "shark", "crab", "mage", "jelly", "frog", "phoenix", "owl", "builder", "nova",
  "ninja_skippy", "ninja_rollie", "ninja_snoozy",
  "researcher_skippy", "researcher_rollie", "researcher_snoozy",
  "student_skippy", "student_rollie", "student_snoozy"];

export function roleAvatar(settings, role) {
  const avatar = settings?.[role]?.avatar;
  return avatars.includes(avatar) ? avatar : role === "shadow" ? "shade" : "frog";
}

export const cats = [
  { zh: "跳跳", en: "Skippy" },
  { zh: "卷卷", en: "Rollie" },
  { zh: "躺躺", en: "Snoozy" },
];

export const themes = [
  { zh: "星航员", en: "Astronaut", keys: ["orbit", "nova", "jelly"] },
  { zh: "夜行者", en: "Nightfall", keys: ["mage", "shade", "owl"] },
  { zh: "新芽", en: "Sprout", keys: ["frog", "bee", "sprout"] },
  { zh: "探险家", en: "Explorer", keys: ["scout", "shark", "phoenix"] },
  { zh: "工程师", en: "Engineer", keys: ["builder", "pixel", "panda"] },
  { zh: "星邮员", en: "Courier", keys: ["fox", "crab", "bunny"] },
  { zh: "忍者", en: "Ninja", keys: ["ninja_skippy", "ninja_rollie", "ninja_snoozy"] },
  { zh: "研究员", en: "Researcher", keys: ["researcher_skippy", "researcher_rollie", "researcher_snoozy"] },
  { zh: "学生", en: "Student", keys: ["student_skippy", "student_rollie", "student_snoozy"] },
];
