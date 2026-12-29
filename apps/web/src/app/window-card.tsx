"use client";

import { useCallback, useRef, useState } from "react";
import type { PointerEvent, ReactNode } from "react";

const capturePointer = (target: Element, pointerId: number) => {
  try {
    target.setPointerCapture(pointerId);

    return true;
  } catch {
    return false;
  }
};

export const WindowCard = ({
  titlebar,
  children,
}: {
  titlebar: ReactNode;
  children: ReactNode;
}) => {
  const [offset, setOffset] = useState({ x: 0, y: 0 });

  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    baseX: number;
    baseY: number;
  } | null>(null);

  const onPointerDown = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 && e.pointerType === "mouse") {
        return;
      }

      dragRef.current = {
        baseX: offset.x,
        baseY: offset.y,
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
      };

      capturePointer(e.currentTarget, e.pointerId);
    },
    [offset],
  );

  const onPointerMove = useCallback((e: PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;

    if (!d || d.pointerId !== e.pointerId) {
      return;
    }

    setOffset({ x: d.baseX + (e.clientX - d.startX), y: d.baseY + (e.clientY - d.startY) });
  }, []);

  const onPointerUp = useCallback((e: PointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId === e.pointerId) {
      dragRef.current = null;
    }
  }, []);

  return (
    <div
      className="px-window relative w-full max-w-xl"
      style={{
        transform: offset.x || offset.y ? `translate(${offset.x}px, ${offset.y}px)` : undefined,
      }}
    >
      <div
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        className="touch-none select-none"
      >
        {titlebar}
      </div>
      {children}
    </div>
  );
};
