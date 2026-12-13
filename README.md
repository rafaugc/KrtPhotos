# KrtPhotos

Encuentra las fotos de tu kart en la carpeta de la carrera.

1. Escribe tu dorsal en la placa amarilla.
2. Pega (Cmd+V) una foto donde se vea a tu piloto y marca un recuadro ajustado, del casco a las rodillas.
3. Arrastra la carpeta de fotos, un zip o las fotos sueltas.
4. Pulsa **Buscar mi kart**, revisa las dudosas y descarga las tuyas.

Todo se procesa en tu navegador: ninguna foto se sube a ningún servidor.

## Cómo reconoce tu kart

Combina dos pistas:

- **Dorsal.** Localiza las placas amarillas de cada foto y lee el número. Si lee
  el tuyo, la foto va a "Seguras". Solo funciona cuando la placa se ve de cerca y
  de frente; cada foto muestra los dorsales que ha leído.
- **Colores del piloto.** Aprende los colores del piloto en la foto de referencia
  (mono, casco) y en qué franja del cuerpo aparece cada uno, y busca esa misma
  combinación en cada foto. Encuentra las fotos donde el dorsal no se lee.

Las fotos tomadas uno o dos segundos antes o después de una coincidencia segura
se proponen como dudosas. Puedes buscar solo con el dorsal, solo con la foto de
referencia o con las dos cosas (lo recomendable).

La lectura de dorsales usa [Tesseract.js](https://github.com/naptha/tesseract.js)
(Apache-2.0), incluido en `vendor/`.

## Pendiente

- Pegar directamente un enlace de Dropbox o Google Drive.
- Guardar en Google Fotos.
