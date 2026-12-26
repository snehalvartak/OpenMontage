import React from "react";
import { Composition, registerRoot } from "remotion";
import { PuppetSample } from "./PuppetSample";
import { PUPPET_DEFAULTS } from "./acting";
import { toFrame } from "../frames";

const Root = () => (
  <Composition
    id="OriginalCastReview"
    component={PuppetSample}
    width={1920}
    height={1080}
    fps={30}
    durationInFrames={234}
    calculateMetadata={({ props }) => ({ durationInFrames: toFrame(props.total, 30) })}
    defaultProps={{ ...PUPPET_DEFAULTS, total: 7.8 }}
  />
);

registerRoot(Root);
