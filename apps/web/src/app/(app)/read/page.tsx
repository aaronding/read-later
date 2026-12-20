import type { Metadata } from "next";
import { LibraryPage } from "@/components/library-page";
import { parseReadView } from "@/lib/reader-origin";

export const metadata: Metadata = {
  title: "Read",
};

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const view = parseReadView(params.view);
  return <LibraryPage view={view} searchParams={searchParams} />;
}
