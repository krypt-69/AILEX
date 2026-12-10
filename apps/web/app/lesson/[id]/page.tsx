"use client";

import dynamic from "next/dynamic";
import { useParams } from "next/navigation";

const Player = dynamic(() => import("./Player"), {
  ssr: false,
  loading: () => (
    <div style={{ padding: 32, fontFamily: "system-ui" }}>Loading player…</div>
  ),
});

export default function DynamicLessonPage() {
  const params = useParams<{ id: string }>();
  if (!params?.id) {
    return <div style={{ padding: 32, fontFamily: "system-ui" }}>Loading lesson…</div>;
  }
  return <Player id={params.id} />;
}
