$svgPath = ".\public\brand-mark.svg"
if (-not (Test-Path $svgPath)) {
    Write-Host "Error: Could not find $svgPath" -ForegroundColor Red
    exit 1
}

$svgContent = Get-Content $svgPath -Raw

# This HTML perfectly draws the SVG onto a canvas and exports a high-quality PNG
$htmlTemplate = @"
<!DOCTYPE html>
<html>
<body>
  <script>
    const svgString = `$($svgContent | ConvertTo-Json)`;
    const img = new Image();
    const svgUrl = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgString);
    
    img.onload = function() {
      const sizes = [192, 512];
      sizes.forEach(size => {
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        
        // Fill background with your dark theme color
        ctx.fillStyle = '#0b1512';
        ctx.fillRect(0, 0, size, size);
        
        // Scale the logo with 15% padding
        const padding = size * 0.15;
        const maxSize = size - (padding * 2);
        const scale = Math.min(maxSize / img.width, maxSize / img.height);
        const w = img.width * scale;
        const h = img.height * scale;
        
        ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
        
        // Trigger download
        const a = document.createElement('a');
        a.href = canvas.toDataURL('image/png');
        a.download = size === 192 ? 'manifest-icon-192.maskable.png' : 'manifest-icon-512.maskable.png';
        document.body.appendChild(a);
        a.click();
      });
    };
    img.src = svgUrl;
  </script>
</body>
</html>
"@

Set-Content -Path ".\public\fix-icon.html" -Value $htmlTemplate -Encoding UTF8
Start-Process ".\public\fix-icon.html"
Write-Host "✅ A browser window opened. It should automatically download two new PNG files. Move them into your 'public' folder, overwriting the old ones." -ForegroundColor Green
