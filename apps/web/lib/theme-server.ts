import "server-only";
import { cookies } from "next/headers";
import { isTheme, THEME_COOKIE } from "./theme";

/** The theme the person chose (gt_theme cookie), or undefined to follow the device. */
export async function getTheme(): Promise<"light" | "dark" | undefined> {
  const v = (await cookies()).get(THEME_COOKIE)?.value;
  return isTheme(v) ? v : undefined;
}
