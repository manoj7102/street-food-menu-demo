(function installAndroidPrintBridge(windowObject) {
  "use strict";
  const nativePrompt = windowObject.prompt;
  if (typeof nativePrompt !== "function") return;
  windowObject.print = function requestAndroidPrint() {
    nativePrompt.call(windowObject, "__KING_VADAPAV_ANDROID_PRINT_V1__", "");
  };
})(window);
