# Pasa member avatars

[简体中文](../Crew-Art.md) · **English**

Skippy (跳跳) is a tabby with a white chest, Rollie (卷卷) is a round-faced blue shorthair and Snoozy (躺躺) is a pale apricot and blue-gray calico. Each cat has nine full-body pixel art outfits. You can choose any of the 27 combinations independently for Pasa (PA), Shadow and each Worker.

## Change a member's outfit

1. In the **Pasa Club** member list, click the avatar of Pasa, Shadow or a Worker to open that member's settings.
2. Choose a **Cat** and a **Theme** and check the preview. Changing the cat keeps the theme, and changing the theme keeps the cat.
3. Click **Save settings** for Pasa or Shadow, or **Save changes** for a Worker. Return to **Overview** to see the new look. Avatar changes take effect immediately without a reload. The member ID, sessions and job history stay the same.

You can also tell PA which member, cat and outfit you want. The table pairs sample requests with the [management actions](M2.md#manage-in-chat) PA submits. The reviewer is the Worker created through [recommended setup](Setup.md).

| What you can say | Action PA submits |
| --- | --- |
| Give Pasa the Skippy avatar with the Ninja outfit. | `{"op":"configure","target":"pa","changes":{"avatar":"ninja_skippy"}}` |
| Give Shadow the Rollie avatar with the Astronaut outfit. | `{"op":"configure","target":"shadow","changes":{"avatar":"nova"}}` |
| Give my reviewer the Snoozy avatar with the Engineer outfit. | `{"op":"configure","target":"worker:reviewer","changes":{"avatar":"panda"}}` |

## Avatar settings

The optional settings `pa.avatar`, `shadow.avatar` and `workers[].avatar` all accept the same 27 IDs. Find the theme's row and the cat's column to look up a combination. Existing settings work without any file changes.

| Theme | Skippy | Rollie | Snoozy |
| --- | --- | --- | --- |
| Astronaut | `orbit` | `nova` | `jelly` |
| Nightfall | `mage` | `shade` | `owl` |
| Sprout | `frog` | `bee` | `sprout` |
| Explorer | `scout` | `shark` | `phoenix` |
| Engineer | `builder` | `pixel` | `panda` |
| Courier | `fox` | `crab` | `bunny` |
| Ninja | `ninja_skippy` | `ninja_rollie` | `ninja_snoozy` |
| Researcher | `researcher_skippy` | `researcher_rollie` | `researcher_snoozy` |
| Student | `student_skippy` | `student_rollie` | `student_snoozy` |

The defaults are Sprout Skippy for Pasa (`frog`), Nightfall Rollie for Shadow (`shade`) and Sprout Snoozy for the general assistant (`sprout`).

## Local artwork

The built-in image generator used the space figurine and pixel portrait concepts for the three cats. Each cat keeps its markings and eye shape. The pose and expression change with the outfit. As engineers, Skippy tightens a nut, Rollie holds a gear and adjusts a helmet, and Snoozy raises a screwdriver in triumph. The console loads three transparent PNG sprite sheets from the local service. The original concept art stays out of the distribution.

- [crew.png](../../packages/channel-web/public/crew.png) has three columns and two rows. The IDs in row order are `orbit`, `shade`, `sprout`, `fox`, `pixel` and `scout`.
- [crew-plus.png](../../packages/channel-web/public/crew-plus.png) has four columns and three rows. The IDs in row order are `bunny`, `bee`, `panda`, `shark`, `crab`, `mage`, `jelly`, `frog`, `phoenix`, `owl`, `builder` and `nova`.
- [crew-extra.png](../../packages/channel-web/public/crew-extra.png) shows Ninja, Researcher and Student from top to bottom. Each row shows Skippy, Rollie and Snoozy from left to right.
