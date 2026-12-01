# GridSpeak

The purpose of the game is to maximize the bit rate achievable by a human player. 

In GridSpeak, you click or tap the lime square on a 35 × 35 grid and say the digit on it. This way - the game is able to ellicit two input modalities from the player without added extra effort per trial.

# Playing the game

Play the game online @ [GridSpeak](https://science.nisch.al). 

1. Find the lime square
2. Speak the number as you click. See 0? Say “zero” out loud as you click or tap that square.
3. You can play a 60 second practice or final round.


# Running locally
- `./run.sh` opens the frontend on localhost. Connects to the hosted backend with GEMINI API KEY.
- `./run.sh --local --gemini-api-key='YOUR_KEY'` runs the backend locally with your Gemini API key. If you already set `GEMINI_API_KEY`, just run `./run.sh --local`.


# Motivations & Development Process

![](image.png)

The value function is extremely clear. High N impacts the value per trail, but scales logarithmically. Thus its only valuable to maximize it until it does not over-burden the player with more time spent per trail or increase the chances of a error. 

The second lever is how fast and accurate the game can make each trail. This can be done via a combination of several techniques -
1. Input modalities
2. Clever interaction design 
3. Making the game for immersive/ fun

A lot of current attempts at building such a game are 
- Typing alphabets as they show up on a screen - leveraging the familiar keyboard input modality but this only maximises score for a fraction of population who are fast typers. 
- Some attempts make it an immersive game like experience where the player gets a more fun reward for doing right trials but still limited by choices per trial. 
- Webgrid by Neuralink maximises N beacause of a grid-based layout but leaves bit-rate gains on the table by using just one input modality (touch/mouse).

I've found that leveraging multi-sensory coordinations that humans are naturally good at like driving while speaking with co-passengers or doing mettings while actively taking notes are under-explored.

Speech is one of the fastest way to communicate human thought to computers - as marked by the remarkable growth of products like WisprFlow. I wanted to combine the power of touch/type along with speech and take a classic webgrid beyond its normal baseline.

I started with a 35*35 grid - because it was big enough to be played on a 14-16" laptop which most audience attempting this game would have and will find it comfortable grid size. 

I initially experimented with sampling between all 26 alphabets and numbers 0-9 and decoding them using a decision model (Gemini Decisions API). In my benchmarks Gemini was disproportionately worse at single-alphabet decision making and confidence thresholds. It was however around 95% accurate at decoding numbers, so I eventually decided to only sample between 0-9.

The player's hand picks one of 1,225 squares on a 35 × 35 grid. While they aim, their voice adds one of ten digits. Together they identify one of **12,250 equally likely targets**, sampled independently with replacement. Both the square and the digit must match for a correct trial. By doing this we could increase the bit rate by from **10.26 bits per net hit** for 35*35 choices to **13.58** for 35*35*10 without hardly adding any more cognitive effort on a large share of human population. In one minute, **46 net hits** using both inputs beat **60 net hits** with pointing alone

Next step of the project is to post-train an open-source audio decision model with alphabet-level data in order to increase N even more.
