"use client";

import { useState } from "react";
import { AccessGate } from "./AccessGate";
import { isMiniWindow, MiniApp } from "./MiniWindow";
import { PlannerProvider } from "./PlannerProvider";
import { Shell } from "./Shell";
import { Logo } from "./ui";

function Splash() {
  return (
    <div className="grid min-h-dvh place-items-center">
      <div className="flex flex-col items-center gap-3">
        <div className="breathe">
          <Logo />
        </div>
        <p className="text-xs text-faint">불러오는 중…</p>
      </div>
    </div>
  );
}

export function App() {
  // 미니 창(?mini=1, PC 작은 달력 창) — 달력만 그린다. 알림·알람 엔진(Shell)은 본 앱만 돌린다
  const [mini] = useState(isMiniWindow);
  if (mini)
    return (
      <PlannerProvider splash={<Splash />} lite>
        <MiniApp />
      </PlannerProvider>
    );
  return (
    <PlannerProvider splash={<Splash />}>
      <AccessGate>
        <Shell />
      </AccessGate>
    </PlannerProvider>
  );
}
