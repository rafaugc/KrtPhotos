# KrtPhotos

Encuentra las fotos de tu kart en la carpeta de la carrera.

1. Escribe tu dorsal en la placa amarilla.
2. Pega (Cmd+V) una foto donde se vea a tu piloto y marca un recuadro ajustado, del casco a las rodillas.
3. Arrastra la carpeta de fotos, un zip o las fotos sueltas, o pega el enlace de
   Dropbox, de Drive o de una página con las fotos.
4. Pulsa **Buscar mi kart**, revisa las dudosas y descarga las tuyas.

El reconocimiento se hace en tu navegador. Al cargar desde un enlace, las fotos
pasan por un intermediario propio (un Cloudflare Worker, `krtphotos-proxy`) que
solo las reenvía: los navegadores no dejan que una web lea Dropbox o Drive
directamente.

## Cómo reconoce tu kart

Combina dos pistas:

- **Dorsal.** Busca las placas de dos maneras: por su color amarillo en toda la
  foto y, alrededor de donde ha encontrado al piloto, con un detector de texto.
  Cada placa la leen dos motores (Tesseract y PaddleOCR) y el número solo se da
  por bueno cuando varias lecturas coinciden. Si lee el tuyo, la foto va a
  "Seguras". Cada foto muestra los dorsales leídos.
- **Colores del piloto.** Aprende los colores del piloto en la foto de referencia
  (mono, casco) y en qué franja del cuerpo aparece cada uno, y busca esa misma
  combinación en cada foto. Encuentra las fotos donde el dorsal no se lee.

Las fotos tomadas uno o dos segundos antes o después de una coincidencia segura
se proponen como dudosas. Puedes buscar solo con el dorsal, solo con la foto de
referencia o con las dos cosas (lo recomendable).

La lectura de dorsales usa [Tesseract.js](https://github.com/naptha/tesseract.js)
(Apache-2.0), [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) (MIT) y
los modelos PP-OCRv4 de [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR)
(Apache-2.0), todos incluidos en `vendor/`. La primera búsqueda descarga unos
35 MB; después quedan guardados en el navegador.

## Pendiente

- Subcarpetas de Drive.

## Galerías que piden pulsar un botón o iniciar sesión

La app no entra por ti en esas páginas. Arrastra el botón **Enviar a KrtPhotos**
(en la pantalla inicial) a la barra de marcadores, abre la galería como siempre y
pulsa ese marcador: recoge las fotos de la página que estás viendo y las manda a
KrtPhotos.
- Guardar en Google Fotos.
