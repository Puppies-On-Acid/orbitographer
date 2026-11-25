/** Reverse-Z and logarithmic fragment depth must not be used together. */
export function chooseSceneDepthMode(hasClipControl: boolean): {
  reversedDepthBuffer: boolean;
  logarithmicDepthBuffer: boolean;
} {
  return {
    reversedDepthBuffer: hasClipControl,
    logarithmicDepthBuffer: !hasClipControl
  };
}
