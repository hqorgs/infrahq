# Homebrew formula for InfraHQ (#635)
class Infrahq < Formula
  desc "Open-source multi-cloud PaaS control plane for AWS, GCP, Hetzner & Cloudflare"
  homepage "https://infrahq.org"
  url "https://github.com/hqorgs/infrahq/archive/refs/tags/v1.4.0.tar.gz"
  license "MIT"

  depends_on "oven-sh/bun/bun"

  def install
    libexec.install Dir["*"]
    (bin/"infrahq").write_env_script libexec/"buddy", PATH: "#{Formula["oven-sh/bun/bun"].opt_bin}:$PATH"
  end

  test do
    system "#{bin}/infrahq", "--version"
  end
end
