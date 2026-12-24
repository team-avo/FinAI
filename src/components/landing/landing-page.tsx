import {
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  BadgeCheck,
  Ban,
  BookOpenCheck,
  Camera,
  ChartPie,
  Check,
  CheckCheck,
  EllipsisVertical,
  FileCheck,
  FileText,
  Landmark,
  MessageCircle,
  Mic,
  Paperclip,
  Phone,
  ScanLine,
  ShieldCheck,
  Smile,
  Sparkles,
  UserCheck,
  Video,
} from "lucide-react";
import { IBM_Plex_Mono, Schibsted_Grotesk } from "next/font/google";
import Image from "next/image";
import Link from "next/link";
import { ChatDemo } from "./chat-demo";
import s from "./landing.module.css";
import { LandingEffects } from "./landing-effects";
import { PlanCards, SignupButton, SignupProvider } from "./signup";

const sans = Schibsted_Grotesk({
  subsets: ["latin"],
  variable: "--l-sans",
  display: "swap",
});

const mono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--l-mono",
  display: "swap",
});

// Every figure on this page is sample data.

const RAILS = [
  { label: "WhatsApp" },
  { label: "Zoho Books" },
  { label: "GST · CGST · SGST · IGST" },
  { label: "Bank statements" },
  { label: "Bills & receipts" },
  { label: "₹ lakh & crore" },
  { label: "FY April–March" },
  { label: "Tally Prime · coming soon", soon: true },
  { label: "QuickBooks · coming soon", soon: true },
];

const STEPS = [
  {
    icon: MessageCircle,
    title: "Send it on WhatsApp",
    body: "A photo of a bill, a bank statement, an invoice request or a plain question.",
  },
  {
    icon: ScanLine,
    title: "pency.ai reads it",
    body: "It picks out amounts, dates, parties and GST, and suggests a category.",
  },
  {
    icon: BadgeCheck,
    title: "You check it",
    body: "Invoices wait for your review. Nothing goes to a client without your yes.",
  },
  {
    icon: BookOpenCheck,
    title: "Your books update",
    body: "Everything lands in Zoho Books, and your P&L is one message away.",
  },
];

// Each promise lights up in turn with its matching event on the console radar.
const CONTROLS = [
  {
    icon: FileCheck,
    title: "You review every invoice",
    body: "Nothing reaches a client until you've checked it and said yes.",
    state: "Always on",
  },
  {
    icon: UserCheck,
    title: "Only numbers you approve",
    body: "pency.ai replies only to the WhatsApp numbers you've added.",
    state: "Allow-list",
  },
  {
    icon: ArrowLeftRight,
    title: "Honest profit",
    body: "Transfers between your own accounts aren't counted as money in or out.",
    state: "Automatic",
  },
  {
    icon: BookOpenCheck,
    title: "Your books, your account",
    body: "Everything is kept in your own Zoho Books. pency.ai works inside it.",
    state: "Zoho Books",
  },
];

// Sample activity for the console log (numbers masked to the last 4 digits).
const GUARD_LOG = [
  { t: "10:41", tone: "logGreen", text: "INV-0042 drafted · held for your review" },
  { t: "10:42", tone: "logMint", text: "You approved INV-0042 · sent from Zoho Books" },
  { t: "10:43", tone: "logBlue", text: "₹5,00,000 to own account · left out of profit" },
  { t: "10:45", tone: "logRose", text: "Message from ••••4821 · not on your list · ignored" },
] as const;

const TILES = [
  { big: "₹1,25,000", body: "Amounts in lakhs and crores, written the way you write them." },
  { big: "18% → 9+9", body: "CGST and SGST, or IGST, worked out on every line." },
  { big: "Apr → Mar", body: "Reports follow your financial year, not the calendar year." },
  { big: "0 apps", body: "Nothing new to install. It works in the WhatsApp you already use." },
];

export function LandingPage() {
  return (
    <div className={`${s.page} ${sans.variable} ${mono.variable}`}>
      <SignupProvider>
        <div className={s.progress} aria-hidden="true" />

        <header className={s.nav}>
          <div className={s.navIn}>
            <Link href="/" aria-label="pency.ai home">
              <Logo />
            </Link>
            <nav className={s.navLinks} aria-label="Page sections">
              <a href="#how">How it works</a>
              <a href="#features">Features</a>
              <a href="#control">Control</a>
              <Link href="/explainer">For investors</Link>
            </nav>
            <div className={s.navActions}>
              <SignupButton className={s.navGhost}>Sign up</SignupButton>
              <Link href="/login" className={s.navCta}>
                Sign in <ArrowRight size={16} />
              </Link>
            </div>
          </div>
        </header>

        <main>
          {/* ───────── hero ───────── */}
          <section className={s.hero}>
            <div className={s.heroBg} aria-hidden="true">
              <div className={s.aurora1} />
              <div className={s.aurora2} />
              <div className={s.aurora3} />
              <div className={s.stars} />
              <div className={s.floor} />
            </div>

            <div className={s.heroIn}>
              <div>
                <p className={s.eyebrow}>
                  <span className={s.pulse} />
                  Accounting on WhatsApp · Built for India
                </p>
                <h1 className={s.h1}>
                  <span>Bookkeeping</span>
                  <span>as easy as</span>
                  <span>
                    <span className={s.h1Glow}>sending a text.</span>
                    <span className={s.caret} aria-hidden="true" />
                  </span>
                </h1>
                <p className={s.lead}>
                  pency.ai is an AI accountant that lives in your WhatsApp. Send it a bill, a bank
                  statement or a question. It keeps your books in Zoho Books up to date and shows
                  you where your money went.
                </p>
                <div className={s.ctas}>
                  <Link href="/login" className={s.btnPrimary}>
                    Sign in <ArrowRight size={18} />
                  </Link>
                  <a href="#how" className={s.btnGhost}>
                    See how it works
                  </a>
                </div>
                <ul className={s.heroFacts}>
                  <li>
                    <Check size={14} /> Works with Zoho Books
                  </li>
                  <li>
                    <Check size={14} /> GST-ready
                  </li>
                  <li>
                    <Check size={14} /> Your yes on every invoice
                  </li>
                </ul>
              </div>

              <div className={s.heroVisual}>
                <div className={s.orbit} aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </div>

                <div className={s.stage}>
                  <div
                    className={s.phone}
                    data-tilt=""
                    role="img"
                    aria-label="A WhatsApp chat with pency.ai: an invoice request becomes a draft invoice, a bank statement is read, and a P&L picture comes back."
                  >
                    <ChatDemo />
                  </div>

                  <div className={`${s.holo} ${s.holoA}`} aria-hidden="true">
                    <span className={s.holoLabel}>
                      <Sparkles size={12} /> GST split
                    </span>
                    <span className={s.holoRow}>
                      <span>Design work</span>
                      <b>₹4,50,000</b>
                    </span>
                    <span className={s.holoRow}>
                      <span>CGST 9%</span>
                      <b>₹40,500</b>
                    </span>
                    <span className={s.holoRow}>
                      <span>SGST 9%</span>
                      <b>₹40,500</b>
                    </span>
                  </div>

                  <div className={`${s.holo} ${s.holoB}`} aria-hidden="true">
                    <span className={s.holoLabel}>
                      <Landmark size={12} /> Categorised
                    </span>
                    <span className={s.holoRow}>
                      <span>RENT NOV</span>
                      <b>₹1,20,000</b>
                    </span>
                    <span className={s.holoRow}>
                      <span className={s.holoArrow}>→ Rent</span>
                      <span className={s.holoNote}>✓ suggested</span>
                    </span>
                  </div>

                  <div className={`${s.holo} ${s.holoC}`} aria-hidden="true">
                    <span className={s.holoLabel}>
                      <ChartPie size={12} /> Net profit · Nov
                    </span>
                    <span className={s.holoBig}>₹9,77,500</span>
                    <span className={s.holoMeter}>
                      <i />
                    </span>
                    <span className={s.holoNote}>You kept 23% of money in</span>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* ───────── rails ───────── */}
          <section className={s.rails} aria-label="What pency.ai works with">
            <div className={s.marquee}>
              <div className={s.track}>
                {[0, 1].map((copy) =>
                  RAILS.map((r) => (
                    <span
                      key={`${copy}-${r.label}`}
                      className={`${s.railItem} ${r.soon ? s.railSoon : ""}`}
                      aria-hidden={copy === 1 ? "true" : undefined}
                    >
                      {r.label}
                    </span>
                  )),
                )}
              </div>
            </div>
          </section>

          {/* ───────── message → books ───────── */}
          <section className={`${s.section} ${s.gridBg}`}>
            <header className={`${s.secHead} ${s.reveal}`}>
              <p className={s.kicker}>{"// from a message to your books"}</p>
              <h2 className={s.h2}>
                One text in.
                <br />
                <span className={s.grad}>A real invoice out.</span>
              </h2>
              <p className={s.secLead}>
                Behind the friendly reply, pency.ai turns your words into structured data and drafts a
                GST invoice for you to check. Approve it, and it's raised in Zoho Books and sent to
                your client.
              </p>
            </header>

            <div className={s.decode}>
              <div className={`${s.glass} ${s.pane} ${s.reveal}`}>
                <span className={s.paneTag}>01 · you send</span>
                <WaChat />
                <p className={s.paneHint}>Type it the way you'd say it. No forms, no codes.</p>
              </div>

              <div className={s.beam} aria-hidden="true">
                <span />
              </div>

              <div className={`${s.glass} ${s.pane} ${s.reveal}`}>
                <span className={s.paneTag}>02 · pency.ai understands</span>
                <pre className={s.code}>
                  <span className={s.k}>customer</span>:{" "}
                  <span className={s.s}>"Greenleaf Retail"</span>
                  {"\n"}
                  <span className={s.k}>item</span>: <span className={s.s}>"Design work"</span>
                  {"\n"}
                  <span className={s.k}>amount</span>: <span className={s.n}>4,50,000</span>
                  {"\n"}
                  <span className={s.k}>gst</span>: <span className={s.n}>18%</span> → CGST 9% +
                  SGST 9%
                  {"\n"}
                  <span className={s.k}>status</span>:{" "}
                  <span className={s.s}>"waiting for you"</span>{" "}
                  <span className={s.cursor} aria-hidden="true" />
                </pre>
              </div>

              <div className={s.beam} aria-hidden="true">
                <span />
              </div>

              <div className={`${s.glass} ${s.pane} ${s.reveal}`}>
                <span className={s.paneTag}>03 · you approve</span>
                <div className={s.inv}>
                  <div className={s.invHead}>
                    <span>Invoice</span>
                    <b>INV-0042</b>
                  </div>
                  <div className={s.invTo}>Greenleaf Retail</div>
                  <div className={s.invRow}>
                    <span>Design work</span>
                    <span>₹4,50,000.00</span>
                  </div>
                  <div className={s.invRow}>
                    <span>CGST 9%</span>
                    <span>₹40,500.00</span>
                  </div>
                  <div className={s.invRow}>
                    <span>SGST 9%</span>
                    <span>₹40,500.00</span>
                  </div>
                  <div className={`${s.invRow} ${s.invTotal}`}>
                    <span>Total</span>
                    <span>₹5,31,000.00</span>
                  </div>
                  <span className={s.stamp}>
                    <Check size={13} /> Approved · sent from Zoho Books
                  </span>
                </div>
              </div>
            </div>
          </section>

          {/* ───────── how it works ───────── */}
          <section className={`${s.section} ${s.gridBg}`} id="how">
            <header className={`${s.secHead} ${s.reveal}`}>
              <p className={s.kicker}>{"// how it works"}</p>
              <h2 className={s.h2}>
                Four steps. <span className={s.grad}>One chat.</span>
              </h2>
            </header>
            <ol className={s.steps}>
              {STEPS.map((step, i) => (
                <li
                  key={step.title}
                  className={`${s.glass} ${s.spot} ${s.step} ${s.reveal}`}
                  data-spot=""
                >
                  <div className={s.stepTop}>
                    <span className={s.stepIcon}>
                      <step.icon size={26} />
                    </span>
                    <span className={s.stepNum}>0{i + 1}</span>
                  </div>
                  <h3>{step.title}</h3>
                  <p>{step.body}</p>
                </li>
              ))}
            </ol>
          </section>

          {/* ───────── features ───────── */}
          <section className={s.section} id="features">
            <header className={`${s.secHead} ${s.reveal}`}>
              <p className={s.kicker}>{"// what you can do"}</p>
              <h2 className={s.h2}>
                Your whole back office, <span className={s.grad}>in one thread.</span>
              </h2>
              <p className={s.secLead}>
                No dashboard to babysit. When you'd rather look than type, sign in and everything is
                there.
              </p>
            </header>

            <div className={s.bento}>
              <article
                className={`${s.glass} ${s.spot} ${s.card} ${s.cardBig} ${s.reveal}`}
                data-spot=""
              >
                <span className={s.cardTag}>
                  <ChartPie size={14} /> P&amp;L on demand
                </span>
                <h3>Your P&amp;L, as a picture</h3>
                <p>
                  Ask “show my P&amp;L for November” and get one clear image back: what came in,
                  what went out, what you kept, and where it went.
                </p>
                <div className={`${s.cardVis} ${s.cardVisFill}`}>
                  <div className={s.pnlFrame}>
                    <Image
                      src="/landing/pnl-sample-nov.png"
                      alt="Sample pency.ai P&L picture: ₹9,77,500 net profit for November, money in against money out, and spending split by category"
                      width={1080}
                      height={1718}
                      sizes="(max-width: 1023px) 90vw, 440px"
                    />
                  </div>
                </div>
              </article>

              <article className={`${s.glass} ${s.spot} ${s.card} ${s.reveal}`} data-spot="">
                <span className={s.cardTag}>
                  <MessageCircle size={14} /> Invoicing
                </span>
                <h3>Invoice by message</h3>
                <p>
                  Say who, what and how much. pency.ai drafts the GST invoice and waits for your
                  review.
                </p>
                <div className={s.cardVis}>
                  <p className={s.term}>
                    <b>you ›</b> invoice Greenleaf ₹4,50,000
                    <br />
                    <b>pency.ai ›</b> INV-0042 · ₹5,31,000 incl. GST
                    <br />
                    <em>→ waiting for your review</em>
                  </p>
                </div>
              </article>

              <article className={`${s.glass} ${s.spot} ${s.card} ${s.reveal}`} data-spot="">
                <span className={s.cardTag}>
                  <Camera size={14} /> Bills
                </span>
                <h3>Snap a bill</h3>
                <p>
                  Send a photo of a supplier bill. pency.ai reads the supplier, amount, date and GST.
                </p>
                <div className={`${s.cardVis} ${s.receiptWrap}`}>
                  <div className={s.receipt} aria-hidden="true">
                    <div className={s.rcptHead}>SHREE TRADERS</div>
                    <div className={s.rcptLine} style={{ width: "90%" }} />
                    <div className={s.rcptLine} style={{ width: "70%" }} />
                    <div className={s.rcptLine} style={{ width: "82%" }} />
                    <div className={s.rcptLine} style={{ width: "55%" }} />
                    <div className={s.rcptTotal}>
                      <span>TOTAL</span>
                      <span>1,18,000</span>
                    </div>
                    <div className={s.laser} />
                  </div>
                  <div className={s.extract}>
                    <span className={s.pill}>
                      Supplier <b>Shree Traders</b>
                    </span>
                    <span className={s.pill}>
                      Amount <b>₹1,00,000 + ₹18,000 GST</b>
                    </span>
                    <span className={s.pill}>
                      Category <b>Office supplies</b>
                    </span>
                  </div>
                </div>
              </article>

              <article className={`${s.glass} ${s.spot} ${s.card} ${s.reveal}`} data-spot="">
                <span className={s.cardTag}>
                  <FileText size={14} /> Statements
                </span>
                <h3>Forward a bank statement</h3>
                <p>Every transaction is read and given a category you can change.</p>
                <div className={s.cardVis}>
                  <ul className={s.txns}>
                    <li>
                      <span className={s.txnName}>NEFT · GREENLEAF RETAIL</span>
                      <span className={`${s.txnAmt} ${s.txnIn}`}>+₹5,31,000</span>
                      <span className={s.cat}>Sales</span>
                    </li>
                    <li>
                      <span className={s.txnName}>RENT NOV</span>
                      <span className={s.txnAmt}>−₹1,20,000</span>
                      <span className={s.cat}>Rent</span>
                    </li>
                    <li>
                      <span className={s.txnName}>UPI · CLOUD HOSTING</span>
                      <span className={s.txnAmt}>−₹48,600</span>
                      <span className={s.cat}>Software</span>
                    </li>
                    <li>
                      <span className={s.txnName}>IMPS · OWN A/C ••21</span>
                      <span className={s.txnAmt}>−₹5,00,000</span>
                      <span className={`${s.cat} ${s.catTransfer}`}>Transfer · not profit</span>
                    </li>
                  </ul>
                </div>
              </article>

              <article className={`${s.glass} ${s.spot} ${s.card} ${s.reveal}`} data-spot="">
                <span className={s.cardTag}>
                  <Sparkles size={14} /> Answers
                </span>
                <h3>Ask your books</h3>
                <p>Plain questions get answers from your actual books, not a guess.</p>
                <div className={`${s.cardVis} ${s.ask}`}>
                  <span className={s.askQ}>What did I spend on rent last financial year?</span>
                  <span className={s.askA}>
                    <b>₹14,40,000</b> across 12 payments, April 2025 to March 2026.
                  </span>
                </div>
              </article>
            </div>
          </section>

          {/* ───────── control ───────── */}
          <section className={`${s.section} ${s.controlSec}`} id="control">
            <div className={s.control}>
              <div>
                <header className={`${s.secHead} ${s.reveal}`}>
                  <p className={s.kicker}>{"// you stay in control"}</p>
                  <h2 className={s.h2}>
                    AI that asks <span className={s.grad}>before it acts.</span>
                  </h2>
                  <p className={s.secLead}>pency.ai does the busywork. The decisions stay with you.</p>
                </header>
                <ul className={s.checks}>
                  {CONTROLS.map((c, i) => (
                    <li
                      key={c.title}
                      className={`${s.glass} ${s.spot} ${s.ck} ${[s.ck1, s.ck2, s.ck3, s.ck4][i]} ${s.reveal}`}
                      data-spot=""
                    >
                      <span className={s.ckGlow} aria-hidden="true" />
                      <span className={s.ckIcon}>
                        <c.icon size={19} />
                      </span>
                      <div>
                        <h3>{c.title}</h3>
                        <p>{c.body}</p>
                      </div>
                      <span className={s.ckState}>
                        <i />
                        {c.state}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className={`${s.console} ${s.reveal}`} aria-hidden="true">
                <div className={s.consoleBar}>
                  <span className={s.live}>
                    <i />
                    Live
                  </span>
                  <span className={s.consoleTitle}>pency.ai guard</span>
                  <span className={s.consoleStat}>3 events today</span>
                </div>

                <div className={s.radar}>
                  <span className={s.ticks} />
                  <span className={s.ringDash} />
                  <span className={s.sweep} />
                  <span className={s.core}>
                    <span className={s.coreRing} />
                    <span className={`${s.coreRing} ${s.coreRing2}`} />
                    <span className={s.coreGlow} />
                    <ShieldCheck size={36} />
                  </span>

                  <div className={`${s.ev} ${s.evLeft} ${s.evInvoice}`}>
                    <span className={s.evDot} />
                    <span className={s.evLine} />
                    <span className={s.evCard}>
                      <span className={s.evIcon}>
                        <FileText size={14} />
                      </span>
                      <span className={s.evText}>
                        <b>INV-0042 · ₹5,31,000</b>
                        <span className={s.evSwap}>
                          <em>Waiting for your yes</em>
                          <em>✓ Approved · sent</em>
                        </span>
                      </span>
                    </span>
                  </div>

                  <div className={`${s.ev} ${s.evTransfer}`}>
                    <span className={s.evDot} />
                    <span className={s.evLine} />
                    <span className={s.evCard}>
                      <span className={s.evIcon}>
                        <ArrowLeftRight size={14} />
                      </span>
                      <span className={s.evText}>
                        <b>₹5,00,000 · own A/c</b>
                        <em>Left out of profit</em>
                      </span>
                    </span>
                  </div>

                  <div className={`${s.ev} ${s.evLeft} ${s.evNumber}`}>
                    <span className={s.evDot} />
                    <span className={s.evLine} />
                    <span className={s.evCard}>
                      <span className={s.evIcon}>
                        <Ban size={14} />
                      </span>
                      <span className={s.evText}>
                        <b>Unknown ••••4821</b>
                        <em>Not on your list</em>
                      </span>
                    </span>
                  </div>
                </div>

                <div className={s.log}>
                  <div className={s.logTrack}>
                    {[0, 1].flatMap((pass) =>
                      GUARD_LOG.map((l) => (
                        <p key={`${pass}-${l.t}`} className={s[l.tone]}>
                          <time>{l.t}</time>
                          <i />
                          <span>{l.text}</span>
                        </p>
                      )),
                    )}
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* ───────── built for India ───────── */}
          <section className={`${s.section} ${s.gridBg}`}>
            <header className={`${s.secHead} ${s.reveal}`}>
              <p className={s.kicker}>{"// built for India"}</p>
              <h2 className={s.h2}>
                Speaks fluent <span className={s.grad}>GST.</span>
              </h2>
              <p className={s.secLead}>
                The details Indian businesses deal with every day are built in, not bolted on.
              </p>
            </header>
            <div className={s.tiles}>
              {TILES.map((t) => (
                <div
                  key={t.big}
                  className={`${s.glass} ${s.spot} ${s.tile} ${s.reveal}`}
                  data-spot=""
                >
                  <span className={s.tileBig}>{t.big}</span>
                  <p>{t.body}</p>
                </div>
              ))}
            </div>
            <div className={`${s.works} ${s.reveal}`}>
              <span className={s.worksLabel}>Works with</span>
              <span className={s.integ}>
                Zoho Books <span className={`${s.badge} ${s.badgeLive}`}>Live</span>
              </span>
              <span className={s.integ}>
                Tally Prime <span className={s.badge}>Coming soon</span>
              </span>
              <span className={s.integ}>
                QuickBooks <span className={s.badge}>Coming soon</span>
              </span>
            </div>
          </section>

          {/* ───────── final CTA ───────── */}
          <section className={s.final}>
            <div className={s.portal} aria-hidden="true">
              <span />
              <span />
              <span />
            </div>
            <p className={s.kicker}>{"// ready when you are"}</p>
            <h2 className={s.finalH}>
              Your books are <span className={s.grad}>one text away.</span>
            </h2>
            <p className={s.finalP}>
              Pick a plan and sign up your company. It takes about two minutes.
            </p>
            <PlanCards />
            <p className={s.finalSignin}>
              Already using pency.ai?{" "}
              <Link href="/login">
                Sign in <ArrowRight size={15} />
              </Link>
            </p>
          </section>
        </main>

        <footer className={s.footer}>
          <div className={s.footIn}>
            <div className={s.footBrand}>
              <Logo />
              <span>Accounting on WhatsApp · Built for India</span>
            </div>
            <nav className={s.footLinks} aria-label="Footer">
              <a href="#how">How it works</a>
              <Link href="/explainer">For investors</Link>
              <Link href="/login">Sign in</Link>
            </nav>
            <span>© 2026 pency.ai</span>
          </div>
        </footer>

        <LandingEffects />
      </SignupProvider>
    </div>
  );
}

// The message the owner sends, laid out like a WhatsApp chat.
function WaChat() {
  return (
    <div className={`${s.wa} ${s.waCard}`}>
      <div className={s.waHead} aria-hidden="true">
        <ArrowLeft size={18} />
        <span className={s.waAvatar}>P</span>
        <span className={s.waWho}>
          <span className={s.waName}>pency.ai</span>
          <span className={s.waStatus}>online</span>
        </span>
        <span className={s.waIcons}>
          <Video size={18} />
          <Phone size={16} />
          <EllipsisVertical size={18} />
        </span>
      </div>
      <div className={s.waBody}>
        <span className={s.waDay} aria-hidden="true">
          Today
        </span>
        <p className={`${s.waMsg} ${s.waOut}`}>
          Invoice Greenleaf Retail ₹4,50,000 for design work
          <span className={s.waMeta}>
            10:41
            <CheckCheck size={16} className={s.waTicks} />
          </span>
        </p>
      </div>
      <div className={s.waBar} aria-hidden="true">
        <span className={s.waField}>
          <Smile size={19} />
          <span className={s.waPlaceholder}>Message</span>
          <Paperclip size={17} />
          <Camera size={18} />
        </span>
        <span className={s.waMic}>
          <Mic size={18} />
        </span>
      </div>
    </div>
  );
}

function Logo() {
  return (
    <span className={s.logo}>
      <span className={s.logoMark} aria-hidden="true">
        P
      </span>
      <span className={s.logoWord}>pency.ai</span>
    </span>
  );
}
