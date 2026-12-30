"use client";
// What the root page (app/page.tsx) renders for someone who is not signed in
// yet: the sign-in, or the second factor the instance requires. Like
// modules/app-shell/ui/app-entry.tsx they load through lazyView, so their code
// (forms, passkeys, the second factor) comes only with the page that shows
// them – not with every signed-in page, which imports this module too.
// Still rendered on the server, their files preloaded with the page.
import dynamic from "@/modules/ui/ui/lazy-view";
import { pageCode } from "@/modules/ui/page-code";

export const SignIn = dynamic(() => pageCode(() => import("./login")));
export const SecondFactorRequired = dynamic(() => pageCode(() => import("./two-factor").then((m) => m.TwoFactorRequired)));
