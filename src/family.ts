import { DEMO_FAMILY, family } from "./people.ts";

const env = import.meta.env;
const found = env.MODE === "demo" ? DEMO_FAMILY : family(env.VITE_CHILD_NAME, env.VITE_PARENT_NAMES);
export const namesAreSet = found !== null;
export const { child: CHILD, parents: PARENTS } = found ?? DEMO_FAMILY;
/** The child's name, for wording on screens. */
export const KID = CHILD.display_name;
