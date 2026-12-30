/** @type {import('next').NextConfig} */
const backendUrl = process.env.BACKEND_URL || "http://127.0.0.1:8010";
const isStaticExport = process.env.NEXT_EXPORT === "1";

const nextConfig = isStaticExport
  ? {
      output: "export",
      images: {
        unoptimized: true,
      },
    }
  : {
      async rewrites() {
        return [
          {
            source: "/api/:path*",
            destination: `${backendUrl}/api/:path*`,
          },
        ];
      },
    };

export default nextConfig;
