(function installAndroidPrintBridge(windowObject) {
  "use strict";
  const nativePrompt = windowObject.prompt;
  if (typeof nativePrompt !== "function") return;
  windowObject.print = function requestAndroidPrint() {
    const result = nativePrompt.call(windowObject, "__KING_VADAPAV_ANDROID_PRINT_V1__", "");
    if (result !== "printed") {
      throw new Error("Printing is unavailable on this device. Try again on a device with a print service.");
    }
  };
})(window);
