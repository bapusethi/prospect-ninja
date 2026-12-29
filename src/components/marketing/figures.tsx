import type { ReactNode } from "react";
import motion from "./figures.module.css";
import styles from "./marketing.module.css";

/**
 * The site's illustrations: faceless figures built like small sculptures from
 * circles, arches and lines. Everything shares one scale, one ground line and
 * one light (from the left, so right-hand sides are darker). Flat tones only.
 * Orange is a single small mark per scene, always on an interface element.
 */
const BLACK = "#141517";
const CHARCOAL = "#26282c";
const GRAPHITE = "#3d4046";
const ARM = "#50535a";
const GREY = "#6a6d74";
const PAPER = "#ffffff";
const EDGE = "#d3d1c8";
const TEXT = "#c9c7bd";
const STONE = "#e9e7df";
const SHADE = "#dcd9cf";
const ACCENT = "#c94500";

const GROUND = 220;

/* The kit */

function Scene({ children }: { children: ReactNode }) {
  return (
    <svg className={styles.scenery} viewBox="0 0 360 240" fill="none" aria-hidden>
      {children}
    </svg>
  );
}

/** A part that moves on its own: it drifts slowly, and lifts when its card is hovered. */
function Floating({ slow = false, children }: { slow?: boolean; children: ReactNode }) {
  return (
    <g className={styles.lift}>
      <g className={`${styles.float} ${slow ? styles.floatSlow : ""}`}>{children}</g>
    </g>
  );
}

function Shadow({ x, w = 40 }: { x: number; w?: number }) {
  return <ellipse cx={x + 6} cy={GROUND + 1} rx={w} ry={5} fill={SHADE} />;
}

function Head({ x, y, r = 15 }: { x: number; y: number; r?: number }) {
  return (
    <>
      <circle cx={x} cy={y} r={r} fill={GRAPHITE} />
      <path d={`M${x} ${y - r}A${r} ${r} 0 0 1 ${x} ${y + r}A${r * 1.6} ${r * 1.6} 0 0 0 ${x} ${y - r}Z`} fill={BLACK} />
    </>
  );
}

function Limb({ d, w = 11, tone = ARM }: { d: string; w?: number; tone?: string }) {
  return <path d={d} stroke={tone} strokeWidth={w} strokeLinecap="round" strokeLinejoin="round" />;
}

type Point = [number, number];

/** A part that turns about a point. `className` names its movement in figures.module.css. */
function Joint({ at, className, children }: { at: Point; className: string; children: ReactNode }) {
  return (
    <g className={`${motion.joint} ${className}`} style={{ transformOrigin: `${at[0]}px ${at[1]}px` }}>
      {children}
    </g>
  );
}

/** An arm that bends: the forearm, and anything it holds, moves with the upper arm. */
function Arm({
  shoulder,
  elbow,
  hand,
  upper,
  fore,
  tone,
  children,
}: {
  shoulder: Point;
  elbow: Point;
  hand: Point;
  upper: string;
  fore: string;
  tone?: string;
  children?: ReactNode;
}) {
  return (
    <Joint at={shoulder} className={upper}>
      <Limb d={`M${shoulder}L${elbow}`} tone={tone} />
      <Joint at={elbow} className={fore}>
        <Limb d={`M${elbow}L${hand}`} tone={tone} />
        {children}
      </Joint>
    </Joint>
  );
}

/** A line that draws itself as its profile arrives. */
function Thread({ d, className = "" }: { d: string; className?: string }) {
  return (
    <path
      className={`${motion.drawn} ${motion.thread} ${className}`}
      d={d}
      pathLength={1}
      stroke={GREY}
      strokeWidth={2}
      strokeLinecap="round"
    />
  );
}

/** An arch from `top` to `bottom`, lit on the left, narrowing or widening to `hem`. */
function Torso({
  x,
  top,
  bottom,
  w = 23,
  hem = 20,
  light = CHARCOAL,
  dark = BLACK,
}: {
  x: number;
  top: number;
  bottom: number;
  w?: number;
  hem?: number;
  light?: string;
  dark?: string;
}) {
  return (
    <>
      <path d={`M${x - hem} ${bottom}H${x + hem}L${x + w} ${top + w}A${w} ${w} 0 0 0 ${x - w} ${top + w}Z`} fill={light} />
      <path
        d={`M${x} ${top}A${w} ${w} 0 0 1 ${x + w} ${top + w}L${x + hem} ${bottom}H${x + hem * 0.3}L${x + w * 0.42} ${top + w}Q${x + w * 0.36} ${top + 6} ${x} ${top}Z`}
        fill={dark}
      />
    </>
  );
}

/** A standing figure: one unbroken line from shoulder to floor, split only by the light between the legs. */
function Standing({ x }: { x: number }) {
  const hip = GROUND - 68;
  return (
    <>
      <Shadow x={x} w={34} />
      <path d={`M${x - 20} ${hip - 1}H${x + 1}L${x - 3} ${GROUND}H${x - 15}Z`} fill={GRAPHITE} />
      <path d={`M${x + 20} ${hip - 1}H${x}L${x + 4} ${GROUND}H${x + 16}Z`} fill={BLACK} />
      <Torso x={x} top={GROUND - 144} bottom={hip} />
      <Head x={x} y={GROUND - 163} />
    </>
  );
}

/** The other person: a single column to the floor, like a chess piece. */
function Monolith({ x }: { x: number }) {
  return (
    <>
      <Shadow x={x} w={38} />
      <Torso x={x} top={GROUND - 140} bottom={GROUND} w={22} hem={27} light={ARM} dark={GRAPHITE} />
      <Head x={x} y={GROUND - 159} />
    </>
  );
}

/** A figure sitting side-on on a block. `flip` turns it to face left; the light still comes from the left. */
function Seated({ x, flip = false }: { x: number; flip?: boolean }) {
  return (
    <>
      <Shadow x={flip ? x - 24 : x + 18} w={60} />
      <g transform={flip ? `translate(${2 * x} 0) scale(-1 1)` : undefined}>
        <Limb d={`M${x + 2} 165H${x + 53}L${x + 49} 214H${x + 62}`} w={12} tone={BLACK} />
        <rect x={x - 28} y={173} width={54} height={47} fill={SHADE} />
        <path d={flip ? `M${x - 28} 173h18v47h-18Z` : `M${x + 8} 173h18v47h-18Z`} fill="#c9c6ba" />
        <Limb d={`M${x} 164H${x + 45}L${x + 41} 214H${x + 53}`} w={14} tone={GRAPHITE} />
        <path d={`M${x - 20} 171V112A23 23 0 0 1 ${x + 26} 112L${x + 18} 171Z`} fill={CHARCOAL} />
        <path
          d={
            flip
              ? `M${x - 20} 171V112A23 23 0 0 1 ${x + 3} 89Q${x - 8} 96 ${x - 8} 114V171Z`
              : `M${x + 3} 89A23 23 0 0 1 ${x + 26} 112L${x + 18} 171H${x + 7}L${x + 13} 112Q${x + 12} 95 ${x + 3} 89Z`
          }
          fill={BLACK}
        />
      </g>
      <Head x={flip ? x - 6 : x + 6} y={69} />
    </>
  );
}

/** Lines standing in for text. */
function Lines({ x, y, widths, tone = TEXT }: { x: number; y: number; widths: number[]; tone?: string }) {
  return (
    <>
      {widths.map((width, index) => (
        <path key={index} d={`M${x} ${y + index * 11}h${width}`} stroke={tone} strokeWidth={4} strokeLinecap="round" />
      ))}
    </>
  );
}

function Sheet({ x, y, w, h, r = 8 }: { x: number; y: number; w: number; h: number; r?: number }) {
  return (
    <>
      <rect x={x + 5} y={y + 6} width={w} height={h} rx={r} fill={SHADE} />
      <rect x={x} y={y} width={w} height={h} rx={r} fill={PAPER} stroke={EDGE} strokeWidth={1.5} />
    </>
  );
}

/** A prospect: a small portrait and two lines. */
function Profile({ x, y, chosen = false }: { x: number; y: number; chosen?: boolean }) {
  return (
    <>
      <Sheet x={x} y={y} w={88} h={36} />
      <circle cx={x + 19} cy={y + 14} r={5} fill={chosen ? CHARCOAL : GREY} />
      <path d={`M${x + 10} ${y + 28}a9 8 0 0 1 18 0Z`} fill={chosen ? CHARCOAL : GREY} />
      <Lines x={x + 37} y={y + 13} widths={[32, 22]} />
      {chosen ? <circle cx={x + 77} cy={y + 24} r={3.5} fill={ACCENT} /> : null}
    </>
  );
}

function Check({ x, y }: { x: number; y: number }) {
  return (
    <>
      <circle cx={x} cy={y} r={15} fill={PAPER} stroke={EDGE} strokeWidth={1.5} />
      <path d={`M${x - 6} ${y}l4.5 5 8-9.5`} stroke={ACCENT} strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
    </>
  );
}

/** A connection: a quiet line with a darker one drawn over it. */
function Link({ d }: { d: string }) {
  return (
    <>
      <path d={d} stroke={EDGE} strokeWidth={2} strokeLinecap="round" />
      <path className={styles.link} d={d} pathLength={1} stroke={GREY} strokeWidth={2} strokeLinecap="round" />
    </>
  );
}

/* How it works */

function Discover() {
  return (
    <Scene>
      <circle cx={104} cy={118} r={92} fill={STONE} />
      <Seated x={76} />
      <path d="M124 152H252M240 152V220" stroke={GREY} strokeWidth={6} strokeLinecap="round" />
      <Joint at={[118, 141]} className={motion.typeFar}>
        <Limb d="M118 141H173" w={10} tone={CHARCOAL} />
      </Joint>
      <path d="M160 146H204L219 106" stroke={BLACK} strokeWidth={6} strokeLinecap="round" strokeLinejoin="round" />
      <Limb d="M82 108L112 143" />
      <Joint at={[112, 143]} className={motion.typeNear}>
        <Limb d="M112 143H150" />
        <Joint at={[150, 143]} className={motion.typeHand}>
          <Limb d="M150 143H162" />
        </Joint>
      </Joint>
      <Thread d="M226 100C238 92 234 40 252 40" />
      <Thread d="M226 104C240 102 246 86 262 86" className={motion.second} />
      <Floating>
        <g className={motion.profile}>
          <Profile x={252} y={22} />
        </g>
      </Floating>
      <Floating slow>
        <g className={`${motion.profile} ${motion.second}`}>
          <Profile x={262} y={70} chosen />
        </g>
      </Floating>
    </Scene>
  );
}

function Draft() {
  return (
    <Scene>
      <path d="M150 220V104A84 84 0 0 1 318 104V220Z" fill={STONE} />
      <Standing x={98} />
      {/* The page holds still, so the pen stays on its line. */}
      <Sheet x={176} y={38} w={112} h={142} r={10} />
      <circle cx={196} cy={60} r={8} fill={GRAPHITE} />
      <Lines x={212} y={60} widths={[42]} tone={GREY} />
      <Lines x={190} y={86} widths={[84, 70, 80, 46]} />
      <path
        className={`${motion.drawn} ${motion.written}`}
        d="M190 146h30"
        pathLength={1}
        stroke={ACCENT}
        strokeWidth={3}
        strokeLinecap="round"
      />
      <Arm shoulder={[110, 98]} elbow={[130.8, 143.5]} hand={[175.0, 118.0]} upper={motion.reviewArm} fore={motion.reviewForearm}>
        <Joint at={[175.0, 118.0]} className={motion.reviewPen}>
          <path d="M178.0 116.2L193.0 107.0" stroke={BLACK} strokeWidth={5} strokeLinecap="round" />
        </Joint>
      </Arm>
      <Floating>
        <path d="M268 146H318Q326 146 326 154V176Q326 184 318 184H284L272 194V184H268Q260 184 260 176V154Q260 146 268 146Z" fill={CHARCOAL} />
        <Lines x={274} y={160} widths={[38, 24]} tone="#8d9096" />
      </Floating>
    </Scene>
  );
}

function Connect() {
  return (
    <Scene>
      <path d="M20 220A160 160 0 0 1 340 220Z" fill={STONE} />
      <Standing x={82} />
      <Monolith x={278} />
      <path className={motion.between} d="M153 115Q180 96 207 115" stroke={GREY} strokeWidth={2} strokeLinecap="round" opacity={0} />
      <Arm
        shoulder={[266.0, 101.0]}
        elbow={[226.5, 125.5]}
        hand={[181.0, 116.0]}
        upper={motion.shakeRight}
        fore={motion.shakeRightForearm}
        tone={CHARCOAL}
      />
      <Arm
        shoulder={[94.0, 98.0]}
        elbow={[133.1, 123.2]}
        hand={[179.0, 116.0]}
        upper={motion.shakeLeft}
        fore={motion.shakeLeftForearm}
      />
      <Floating>
        <g className={motion.tick}>
          <Check x={180} y={78} />
        </g>
      </Floating>
    </Scene>
  );
}

/* Who it's for */

/** The first person through the door. */
function FirstCustomer() {
  return (
    <Scene>
      <path d="M196 220V92A62 62 0 0 1 320 92V220Z" fill={STONE} />
      <path d="M212 220V94A46 46 0 0 1 304 94V220Z" fill={SHADE} />
      <path d="M184 220H332" stroke={EDGE} strokeWidth={2} />
      <Monolith x={258} />
      <Standing x={94} />
      <Limb d="M106 98L136 127L167 115" />
      <Limb d="M246 101L225 129L199 120" tone={CHARCOAL} />
      <Floating>
        <Sheet x={128} y={38} w={52} h={34} />
        <Lines x={139} y={50} widths={[30, 18]} />
        <circle cx={180} cy={38} r={4.5} fill={ACCENT} />
      </Floating>
    </Scene>
  );
}

/** A plinth with a portrait: one type of customer. */
function Segment({ x, h, tone, chosen = false }: { x: number; h: number; tone: string; chosen?: boolean }) {
  const top = GROUND - h;
  return (
    <>
      <rect x={x - 23} y={top} width={46} height={h} fill={STONE} />
      <rect x={x + 7} y={top} width={16} height={h} fill={SHADE} />
      <g className={chosen ? styles.lift : undefined}>
        <g className={chosen ? styles.float : undefined}>
          <circle cx={x} cy={top - 40} r={10} fill={tone} />
          <path d={`M${x - 16} ${top - 5}V${top - 9}a16 16 0 0 1 32 0V${top - 5}Z`} fill={tone} />
        </g>
      </g>
      {chosen ? <circle cx={x} cy={top + 14} r={3.5} fill={ACCENT} /> : null}
    </>
  );
}

function Segments() {
  return (
    <Scene>
      <Segment x={184} h={50} tone={GREY} />
      <Segment x={244} h={92} tone={CHARCOAL} chosen />
      <Segment x={304} h={68} tone={GREY} />
      <path d="M156 220H332" stroke={EDGE} strokeWidth={2} />
      <Standing x={88} />
      <Limb d="M100 98L140 115L194 94" />
    </Scene>
  );
}

/** Nothing leaves the desk unsigned. */
function Control() {
  return (
    <Scene>
      <circle cx={180} cy={112} r={92} fill={STONE} />
      <ellipse cx={186} cy={221} rx={128} ry={5} fill={SHADE} />
      <Torso x={180} top={78} bottom={172} w={33} hem={30} />
      <Head x={180} y={55} r={18} />
      <Limb d="M156 108L124 148L150 162" />
      <Limb d="M204 108L238 146L216 160" />
      <rect x={56} y={168} width={248} height={9} rx={4.5} fill={GRAPHITE} />
      <path d="M78 177V217M282 177V217" stroke={GREY} strokeWidth={6} strokeLinecap="round" />
      <Sheet x={148} y={128} w={64} h={40} r={6} />
      <Lines x={158} y={140} widths={[44]} />
      <path d="M160 156c5-9 9-9 8-3s5 2 8-2 4 4 8 1 6-1 10-2" stroke={ACCENT} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" />
      <path d="M214 158L228 134" stroke={BLACK} strokeWidth={5} strokeLinecap="round" />
      {[0, 1, 2].map((index) => (
        <g key={index}>
          <rect x={70 + index * 3} y={156 - index * 9} width={42} height={12} rx={3} fill={PAPER} stroke={EDGE} strokeWidth={1.5} />
        </g>
      ))}
      <Floating>
        <Sheet x={280} y={66} w={50} h={34} r={6} />
        <path d="M281 70L305 86L329 70" stroke={EDGE} strokeWidth={2} strokeLinejoin="round" />
      </Floating>
      <Link d="M250 132Q276 130 294 110" />
    </Scene>
  );
}

/* Questions */

export function Conversation() {
  return (
    <Scene>
      <Seated x={70} />
      <Seated x={290} flip />
      <Limb d="M76 108L104 138L130 130" />
      <Limb d="M284 108L257 142H231" />
      <Floating>
        <Sheet x={118} y={36} w={62} h={36} r={10} />
        <Lines x={131} y={49} widths={[36, 24]} />
      </Floating>
      <Floating slow>
        <path d="M200 80H242Q250 80 250 88V104Q250 112 242 112H200Q192 112 192 104V88Q192 80 200 80Z" fill={CHARCOAL} />
        <Lines x={204} y={91} widths={[34, 20]} tone="#8d9096" />
      </Floating>
    </Scene>
  );
}

export const STEP_FIGURES = [Discover, Draft, Connect];
export const AUDIENCE_FIGURES = [FirstCustomer, Segments, Control];
