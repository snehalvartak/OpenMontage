import {
  AbsoluteFill,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";

type HeroTitleProps = {
  title: string;
  subtitle?: string;
  /** Color of the leading accent characters and the underline. */
  accentColor?: string;
  /** Color of the remaining title characters. Pass the theme's textColor. */
  textColor?: string;
  /** Subtitle color. */
  subtitleColor?: string;
  /** Font family. Pass the theme's heading font; falls back to Space Grotesk. */
  fontFamily?: string;
  /**
   * Scrim painted behind the title so it separates from whatever is underneath.
   * Defaults to a dark wash; a light theme must pass a light one, otherwise the
   * scrim darkens the backdrop and cancels out the theme's dark text.
   */
  scrimBackground?: string;
  /** Title font size in px (default 72); subtitle scales to 0.4x. */
  fontSize?: number;
};

const DEFAULT_SCRIM =
  "radial-gradient(ellipse at center, rgba(15,23,42,0.35) 0%, rgba(15,23,42,0.55) 100%)";

export const HeroTitle: React.FC<HeroTitleProps> = ({
  title,
  subtitle,
  accentColor = "#22D3EE",
  textColor = "#F8FAFC",
  subtitleColor = "#A78BFA",
  fontFamily = "Space Grotesk, Inter, system-ui, sans-serif",
  scrimBackground = DEFAULT_SCRIM,
  fontSize = 72,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();


  return (
    <AbsoluteFill
      style={{
        justifyContent: "center",
        alignItems: "center",
        background: scrimBackground,
      }}
    >
      <div style={{ textAlign: "center", maxWidth: "85%" }}>
        {/* Main title with per-character spring */}
        <div
          style={{
            fontSize,
            fontWeight: 800,
            fontFamily,
            lineHeight: 1.2,
            display: "flex",
            justifyContent: "center",
            flexWrap: "wrap",
            gap: 0,
          }}
        >
          {/* Chars grouped per word (nowrap) so lines only break between words */}
          {title.split(/( )/).reduce<{ start: number; word: string }[]>((acc, w) => {
            const start = acc.length ? acc[acc.length - 1].start + acc[acc.length - 1].word.length : 0;
            return [...acc, { start, word: w }];
          }, []).filter((g) => g.word.length).map(({ start, word }) => (
            <span key={start} style={{ display: "inline-flex", whiteSpace: "nowrap" }}>
              {word.split("").map((char, j) => {
                const i = start + j;
                const charSpring = spring({
                  frame: frame - i * 1.2,
                  fps,
                  config: { damping: 12, stiffness: 150 },
                });
                return (
                  <span
                    key={i}
                    style={{
                      display: "inline-block",
                      opacity: charSpring,
                      transform: `translateY(${interpolate(charSpring, [0, 1], [30, 0])}px)`,
                      color: i < (title.indexOf(" ") + 1 || title.length) ? accentColor : textColor, // Accent first word
                      whiteSpace: char === " " ? "pre" : undefined,
                      minWidth: char === " " ? "0.3em" : undefined,
                    }}
                  >
                    {char}
                  </span>
                );
              })}
            </span>
          ))}
        </div>

        {/* Subtitle */}
        {subtitle && (
          <div
            style={{
              marginTop: 20,
              opacity: spring({
                frame: frame - title.length * 1.2 - 5,
                fps,
                config: { damping: 20 },
              }),
              fontSize: Math.round(fontSize * 0.4),
              fontWeight: 400,
              color: subtitleColor,
              fontFamily,
              letterSpacing: "0.1em",
              textTransform: "uppercase",
            }}
          >
            {subtitle}
          </div>
        )}

        {/* Animated underline */}
        <div
          style={{
            margin: "24px auto 0",
            height: 3,
            backgroundColor: accentColor,
            borderRadius: 2,
            width: interpolate(
              spring({
                frame: frame - 15,
                fps,
                config: { damping: 15, stiffness: 60 },
              }),
              [0, 1],
              [0, 400]
            ),
          }}
        />
      </div>
    </AbsoluteFill>
  );
};
