"use client";

import {
  ArrowLeft,
  Camera,
  CheckCheck,
  EllipsisVertical,
  Mic,
  Paperclip,
  Phone,
  Smile,
  Video,
} from "lucide-react";
import Image from "next/image";
import { useEffect, useState } from "react";
import s from "./landing.module.css";

// The hero phone plays this conversation on a loop, laid out like a WhatsApp
// chat. Figures are sample data.
type Msg =
  | { who: "you"; time: string; text: string }
  | { who: "you"; time: string; file: string; meta: string }
  | { who: "bot"; time: string; strong?: string; text: string; button?: string; pnl?: boolean };

const SCRIPT: Msg[] = [
  { who: "you", time: "10:41", text: "Invoice Greenleaf Retail ₹4,50,000 for design work" },
  {
    who: "bot",
    time: "10:41",
    strong: "Draft ready: INV-0042.",
    text: " Greenleaf Retail, ₹5,31,000 with 18% GST. Check it before it goes out.",
    button: "Review invoice",
  },
  { who: "you", time: "10:43", file: "November statement.pdf", meta: "3 pages · PDF" },
  {
    who: "bot",
    time: "10:43",
    strong: "Read 142 transactions.",
    text: " I've suggested categories for the 9 I wasn't sure about.",
    button: "See suggestions",
  },
  { who: "you", time: "10:44", text: "Show my P&L for November" },
  {
    who: "bot",
    time: "10:44",
    pnl: true,
    strong: "₹9,77,500 profit",
    text: " in November. You kept 23% of what came in.",
  },
];

export function ChatDemo() {
  const [count, setCount] = useState(1);
  const [typing, setTyping] = useState(false);
  const [fading, setFading] = useState(false);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setCount(SCRIPT.length);
      return;
    }

    let timers: number[] = [];
    const at = (ms: number, fn: () => void) => {
      timers.push(window.setTimeout(fn, ms));
    };

    const run = () => {
      timers = [];
      setFading(false);
      setTyping(false);
      setCount(1);
      let t = 1300;
      SCRIPT.forEach((m, i) => {
        if (i === 0) return;
        if (m.who === "bot") {
          at(t, () => setTyping(true));
          t += 1200;
          at(t, () => {
            setTyping(false);
            setCount(i + 1);
          });
          t += m.pnl ? 1800 : 1500;
        } else {
          at(t, () => setCount(i + 1));
          t += 900;
        }
      });
      at(t + 3600, () => setFading(true));
      at(t + 4300, run);
    };

    run();
    return () => {
      for (const id of timers) window.clearTimeout(id);
    };
  }, []);

  return (
    <div className={`${s.screen} ${s.wa}`}>
      <div className={`${s.waHead} ${s.waHeadPhone}`}>
        <ArrowLeft size={18} />
        <span className={s.waAvatar} aria-hidden="true">
          P
        </span>
        <span className={s.waWho}>
          <span className={s.waName}>pency.ai</span>
          <span className={s.waStatus}>{typing ? "typing…" : "online"}</span>
        </span>
        <span className={s.waIcons} aria-hidden="true">
          <Video size={17} />
          <Phone size={15} />
          <EllipsisVertical size={17} />
        </span>
      </div>

      <div className={`${s.waBody} ${s.waBodyPhone} ${fading ? s.chatFade : ""}`}>
        <span className={s.waDay} aria-hidden="true">
          Today
        </span>
        {SCRIPT.slice(0, count).map((m) => (
          <Bubble key={`${m.who}-${m.time}-${"file" in m ? m.file : m.text}`} m={m} />
        ))}
      </div>

      <div className={`${s.waBar} ${s.waBarPhone}`} aria-hidden="true">
        <span className={s.waField}>
          <Smile size={17} />
          <span className={s.waPlaceholder}>Message</span>
          <Paperclip size={15} />
          <Camera size={16} />
        </span>
        <span className={s.waMic}>
          <Mic size={16} />
        </span>
      </div>
    </div>
  );
}

function Meta({ time, sent }: { time: string; sent?: boolean }) {
  return (
    <span className={s.waMeta}>
      {time}
      {sent && <CheckCheck size={15} className={s.waTicks} />}
    </span>
  );
}

function Bubble({ m }: { m: Msg }) {
  if (m.who === "you") {
    return (
      <div className={`${s.waMsg} ${s.waOut}`}>
        {"file" in m ? (
          <span className={s.waDoc}>
            <span className={s.waDocIcon}>PDF</span>
            <span>
              <span className={s.waDocName}>{m.file}</span>
              <span className={s.waDocMeta}>{m.meta}</span>
            </span>
          </span>
        ) : (
          m.text
        )}
        <Meta time={m.time} sent />
      </div>
    );
  }

  const body = (
    <>
      {m.strong && <b>{m.strong}</b>}
      {m.text}
      <Meta time={m.time} />
    </>
  );

  return (
    <div className={`${s.waMsg} ${s.waIn} ${m.pnl ? s.waMedia : ""}`}>
      {m.pnl ? (
        <>
          <div className={s.waShot}>
            <Image
              src="/landing/pnl-sample-nov.png"
              alt="pency.ai's P&L picture for November: ₹9,77,500 net profit, money in against money out, and spending by category"
              width={1080}
              height={1718}
              sizes="260px"
            />
          </div>
          <span className={s.waCaption}>{body}</span>
        </>
      ) : (
        body
      )}
      {m.button && <span className={s.waBtn}>{m.button}</span>}
    </div>
  );
}
