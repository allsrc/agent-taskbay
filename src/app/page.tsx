import { redirect } from "next/navigation";

/** Home is the queue of what needs you; it lives at /inbox so each item keeps a stable URL. */
export default function RootPage() {
  redirect("/inbox");
}
