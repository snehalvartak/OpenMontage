import React from "react";
import { Composition, registerRoot } from "remotion";
import { PuppetSample, type PuppetSampleProps } from "./PuppetSample";

const Root = () => (
  <Composition
    id="OriginalCastReview"
    component={PuppetSample}
    width={1920}
    height={1080}
    fps={30}
    durationInFrames={234}
    calculateMetadata={({ props }) => ({ durationInFrames: Math.round(props.total * 30) })}
    defaultProps={{ total: 7.8 } as PuppetSampleProps}
  />
);

registerRoot(Root);
