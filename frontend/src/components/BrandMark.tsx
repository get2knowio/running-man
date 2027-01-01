/** The pixel runner of docs/brand/running-man-mark.svg: the same path, cropped to its own height, in the colour of its text. */
const RUNNER = 'M177.01 19.02h42.42v39.5h-42.42zM102.4 58.51h93.62v19.02h-93.62zM84.85 77.53h27.79v20.48h-27.79zM140.43 77.53h68.75v20.48h-68.75zM236.98 77.53h19.02v20.48h-19.02zM71.68 98.01h20.48v17.55h-20.48zM125.81 98.01h51.2v17.55h-51.2zM196.02 98.01h59.98v17.55h-59.98zM71.68 115.57h20.48v7.31h-20.48zM112.64 115.57h64.37v7.31h-64.37zM112.64 122.88h49.74v11.7h-49.74zM102.4 134.58h59.98v5.85h-59.98zM102.4 140.43h93.62v13.17h-93.62zM92.16 153.6h117.03v8.78h-117.03zM92.16 162.38h33.65v14.63h-33.65zM177.01 162.38h32.18v14.63h-32.18zM40.96 177.01h61.44v17.55h-61.44zM162.38 177.01h46.81v17.55h-46.81zM0.0 194.56h71.68v11.7h-71.68zM149.21 194.56h46.81v11.7h-46.81zM0.0 206.26h40.96v10.24h-40.96zM149.21 206.26h27.79v10.24h-27.79zM0.0 216.5h19.02v20.48h-19.02zM149.21 216.5h46.81v20.48h-46.81z'

export default function BrandMark() {
  return (
    <>
      <svg className="brand-mark" viewBox="0 19 256 218" shapeRendering="crispEdges" aria-hidden="true" focusable="false"><path d={RUNNER} /></svg>
      <span className="brand-name">Running Man</span>
    </>
  )
}
