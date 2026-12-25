const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export const ALLOWED_IMAGE_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
];

export function hasValidImageSignature(buffer, contentType) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) {
    return false;
  }

  if (contentType === "image/jpeg") {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }

  if (contentType === "image/png") {
    return (
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a
    );
  }

  if (contentType === "image/webp") {
    return (
      buffer.toString("ascii", 0, 4) === "RIFF" &&
      buffer.toString("ascii", 8, 12) === "WEBP"
    );
  }

  return false;
}

export function validateImageUpload(buffer, contentType) {
  if (!ALLOWED_IMAGE_TYPES.includes(contentType)) {
    return { error: "Only JPG, PNG or WebP images are allowed." };
  }

  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { error: "Choose an image to upload." };
  }

  if (buffer.length > MAX_IMAGE_BYTES) {
    return { error: "Images must be 5 MB or smaller." };
  }

  if (!hasValidImageSignature(buffer, contentType)) {
    return { error: "The uploaded file is not a valid image." };
  }

  return { data: true };
}

function extensionFor(contentType) {
  if (contentType === "image/png") return "png";
  if (contentType === "image/webp") return "webp";
  return "jpg";
}

/**
 * Uploads an image buffer to ImgBB using the server-only IMGBB_API_KEY and
 * returns the public URL. Only the URL is stored in MongoDB.
 */
export async function uploadImageToImgBB(buffer, contentType, baseName = "image") {
  const apiKey = process.env.IMGBB_API_KEY;

  if (!apiKey) {
    return {
      error: {
        status: 503,
        message: "Image uploads are not configured on the server.",
      },
    };
  }

  const imageForm = new FormData();
  const filename = `${baseName}.${extensionFor(contentType)}`;
  imageForm.set("image", new Blob([buffer], { type: contentType }), filename);

  try {
    const url = new URL("https://api.imgbb.com/1/upload");
    url.searchParams.set("key", apiKey);

    const uploadResponse = await fetch(url, {
      method: "POST",
      body: imageForm,
    });

    const uploadResult = await uploadResponse.json();

    if (
      !uploadResponse.ok ||
      uploadResult.success !== true ||
      typeof uploadResult.data?.url !== "string"
    ) {
      return {
        error: {
          status: 502,
          message: "The image service could not upload this file.",
        },
      };
    }

    return { url: uploadResult.data.url };
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message.replace(apiKey, "[redacted]")
        : "Unknown error";
    console.error("ImgBB upload failed:", message);
    return {
      error: {
        status: 502,
        message: "The image service could not upload this file.",
      },
    };
  }
}
