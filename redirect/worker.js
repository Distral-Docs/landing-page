// Sends www.distral.app (any path and query) to https://distral.app with a 301.
export default {
  fetch(request) {
    const url = new URL(request.url);
    url.protocol = "https:";
    url.hostname = "distral.app";
    url.port = "";
    return Response.redirect(url.toString(), 301);
  },
};
