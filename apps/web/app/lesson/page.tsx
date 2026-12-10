"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

export default function LessonIndex() {
  const router = useRouter();
  useEffect(() => { router.replace("/"); }, [router]);
  return <div style={{ padding: 32, fontFamily: "system-ui" }}>Redirecting…</div>;
}
